// Shewchuk 自适应精确谓词（参考其 1997 论文 "Adaptive Precision Floating-Point
// Arithmetic and Fast Robust Geometric Predicates" 的算法，独立实现）。
//
// 两级结构：
//  1) 滤波层：普通 double 计算行列式，并用严格误差界（errbound）判定符号是否可信；
//  2) 精确层：滤波不确定时，用展开算术（expansion arithmetic）把行列式精确求值到
//     符号可判。展开是从 TwoSum/TwoProduct 链生长出的非重叠、按模升序的多倍精度数，
//     其符号等于最大分量的符号。
//
// 符号永远正确；返回值仅符号有效。只依赖 C++17 标准库。

#include "geoforge/tin/predicates.h"

#include <cmath>
#include <vector>

namespace geoforge::tin {
namespace {

// 2^-53，双精度尾数单位的一半（Shewchuk 论文中的 epsilon）。
constexpr double kEpsilon = 1.1102230246251565e-16;
constexpr double kSplitter = 134217729.0; // 2^27 + 1

// errbound = (3 + 16e)e * detsum：orient2d 滤波误差界。
constexpr double kOrientErrbound = (3.0 + 16.0 * kEpsilon) * kEpsilon;
// errbound = (10 + 96e)e * permanent：incircle 滤波误差界。
constexpr double kIncircleErrbound = (10.0 + 96.0 * kEpsilon) * kEpsilon;

inline void TwoSum(double a, double b, double& x, double& y)
{
    x = a + b;
    double bvirt = x - a;
    y = (a - (x - bvirt)) + (b - bvirt);
}

inline void TwoDiff(double a, double b, double& x, double& y)
{
    x = a - b;
    double bvirt = a - x;
    y = (a - (x + bvirt)) + (bvirt - b);
}

inline void Split(double a, double& ahi, double& alo)
{
    double c = kSplitter * a;
    double abig = c - a;
    ahi = c - abig;
    alo = a - ahi;
}

// Dekker 二积：x = a*b 的舍入值，y 为精确误差项（x+y == a*b 精确成立）。
inline void TwoProduct(double a, double b, double& x, double& y)
{
    x = a * b;
    double ahi, alo, bhi, blo;
    Split(a, ahi, alo);
    Split(b, bhi, blo);
    double err1 = x - ahi * bhi;
    double err2 = err1 - alo * bhi;
    double err3 = err2 - ahi * blo;
    y = alo * blo - err3;
}

// 展开（expansion）：按模升序、互不重叠的 double 序列，其代数和为精确值。
using Expansion = std::vector<double>;

// h = e + b（b 为单个 double），精确且保持非重叠升序。
inline void GrowExpansion(const double* e, int elen, double b, Expansion& h)
{
    h.clear();
    h.reserve(static_cast<size_t>(elen) + 1);
    double Q = b;
    for (int i = 0; i < elen; ++i) {
        double Qnew, hh;
        TwoSum(Q, e[i], Qnew, hh);
        if (hh != 0.0)
            h.push_back(hh);
        Q = Qnew;
    }
    if (Q != 0.0 || h.empty())
        h.push_back(Q);
}

// h = e + f（两个展开的精确和）。
inline Expansion ExpansionSum(const Expansion& e, const Expansion& f)
{
    Expansion h = e;
    Expansion tmp;
    for (double fi : f) {
        GrowExpansion(h.data(), static_cast<int>(h.size()), fi, tmp);
        h.swap(tmp);
    }
    return h;
}

// h = e * b（b 为单个 double），逐分量 TwoProduct 后累加，精确。
inline Expansion ScaleExpansion(const Expansion& e, double b)
{
    Expansion h;
    h.reserve(e.size() * 2);
    Expansion tmp;
    for (double ei : e) {
        double hi, lo;
        TwoProduct(ei, b, hi, lo);
        if (lo != 0.0) {
            GrowExpansion(h.data(), static_cast<int>(h.size()), lo, tmp);
            h.swap(tmp);
        }
        if (hi != 0.0) {
            GrowExpansion(h.data(), static_cast<int>(h.size()), hi, tmp);
            h.swap(tmp);
        }
    }
    if (h.empty())
        h.push_back(0.0);
    return h;
}

// h = e * f（两个展开的精确积）。
inline Expansion ExpansionProduct(const Expansion& e, const Expansion& f)
{
    Expansion acc(1, 0.0);
    bool first = true;
    for (double fi : f) {
        Expansion term = ScaleExpansion(e, fi);
        if (first) {
            acc = std::move(term);
            first = false;
        } else {
            acc = ExpansionSum(acc, term);
        }
    }
    return acc;
}

inline Expansion Negate(const Expansion& e)
{
    Expansion n = e;
    for (double& v : n)
        v = -v;
    return n;
}

// 两分量精确差（TwoDiff 的输出本身即精确展开）。
inline Expansion ExactDiff(double a, double b)
{
    Expansion e(2);
    TwoDiff(a, b, e[1], e[0]); // e[0]=误差小项，e[1]=主项，按模升序
    if (e[0] == 0.0)
        e.erase(e.begin());
    return e;
}

// 非重叠升序展开的符号 = 最大（末尾）非零分量的符号。
inline int ExpansionSign(const Expansion& e)
{
    for (auto it = e.rbegin(); it != e.rend(); ++it) {
        if (*it > 0.0)
            return 1;
        if (*it < 0.0)
            return -1;
    }
    return 0;
}

// orient2d 精确层：det = acx*bcy - acy*bcx，其中差与积全部用展开精确求值。
int Orient2dExact(const double* pa, const double* pb, const double* pc)
{
    Expansion acx = ExactDiff(pa[0], pc[0]);
    Expansion acy = ExactDiff(pa[1], pc[1]);
    Expansion bcx = ExactDiff(pb[0], pc[0]);
    Expansion bcy = ExactDiff(pb[1], pc[1]);
    Expansion left = ExpansionProduct(acx, bcy);
    Expansion right = ExpansionProduct(acy, bcx);
    Expansion det = ExpansionSum(left, Negate(right));
    return ExpansionSign(det);
}

// incircle 精确层：平移 d 到原点后求 3x3 行列式 | ax ay ax^2+ay^2 | 的精确符号，
// 其中减法与 lift（ax^2+ay^2）均用展开表示，避免任何舍入损失。
int IncircleExact(const double* pa, const double* pb, const double* pc, const double* pd)
{
    Expansion adx = ExactDiff(pa[0], pd[0]);
    Expansion ady = ExactDiff(pa[1], pd[1]);
    Expansion bdx = ExactDiff(pb[0], pd[0]);
    Expansion bdy = ExactDiff(pb[1], pd[1]);
    Expansion cdx = ExactDiff(pc[0], pd[0]);
    Expansion cdy = ExactDiff(pc[1], pd[1]);

    Expansion alift = ExpansionSum(ExpansionProduct(adx, adx), ExpansionProduct(ady, ady));
    Expansion blift = ExpansionSum(ExpansionProduct(bdx, bdx), ExpansionProduct(bdy, bdy));
    Expansion clift = ExpansionSum(ExpansionProduct(cdx, cdx), ExpansionProduct(cdy, cdy));

    Expansion abdet = ExpansionSum(ExpansionProduct(adx, bdy), Negate(ExpansionProduct(bdx, ady)));
    Expansion bcdet = ExpansionSum(ExpansionProduct(bdx, cdy), Negate(ExpansionProduct(cdx, bdy)));
    Expansion cadet = ExpansionSum(ExpansionProduct(cdx, ady), Negate(ExpansionProduct(adx, cdy)));

    Expansion det = ExpansionSum(
        ExpansionSum(ExpansionProduct(alift, bcdet), ExpansionProduct(blift, cadet)),
        ExpansionProduct(clift, abdet));
    return ExpansionSign(det);
}

} // namespace

double orient2d(const double* pa, const double* pb, const double* pc)
{
    double acx = pa[0] - pc[0];
    double acy = pa[1] - pc[1];
    double bcx = pb[0] - pc[0];
    double bcy = pb[1] - pc[1];
    double detleft = acx * bcy;
    double detright = acy * bcx;
    double det = detleft - detright;
    double detsum;
    if (detleft > 0.0) {
        if (detright <= 0.0)
            return det;
        detsum = detleft + detright;
    } else if (detleft < 0.0) {
        if (detright >= 0.0)
            return det;
        detsum = -detleft - detright;
    } else {
        return det;
    }
    double errbound = kOrientErrbound * detsum;
    if (det >= errbound || -det >= errbound)
        return det;
    return static_cast<double>(Orient2dExact(pa, pb, pc));
}

double incircle(const double* pa, const double* pb, const double* pc, const double* pd)
{
    double adx = pa[0] - pd[0];
    double ady = pa[1] - pd[1];
    double bdx = pb[0] - pd[0];
    double bdy = pb[1] - pd[1];
    double cdx = pc[0] - pd[0];
    double cdy = pc[1] - pd[1];

    double bdxcdy = bdx * cdy;
    double cdxbdy = cdx * bdy;
    double alift = adx * adx + ady * ady;

    double cdxady = cdx * ady;
    double adxcdy = adx * cdy;
    double blift = bdx * bdx + bdy * bdy;

    double adxbdy = adx * bdy;
    double bdxady = bdx * ady;
    double clift = cdx * cdx + cdy * cdy;

    double det = alift * (bdxcdy - cdxbdy)
               + blift * (cdxady - adxcdy)
               + clift * (adxbdy - bdxady);
    double permanent = (std::fabs(bdxcdy) + std::fabs(cdxbdy)) * alift
                     + (std::fabs(cdxady) + std::fabs(adxcdy)) * blift
                     + (std::fabs(adxbdy) + std::fabs(bdxady)) * clift;
    double errbound = kIncircleErrbound * permanent;
    if (det > errbound || -det > errbound)
        return det;
    return static_cast<double>(IncircleExact(pa, pb, pc, pd));
}

} // namespace geoforge::tin
