// 精确谓词测试：基本符号、反对称性、循环置换不变性、共圆零值、
// 近退化已知真值、确定性，以及 1e5 组随机一致性性质。
#include <geoforge/tin/predicates.h>

#include <cmath>
#include <cstdio>
#include <random>

using geoforge::tin::incircle;
using geoforge::tin::orient2d;

static int failures = 0;

static void check(bool condition, const char* what)
{
    if (!condition) {
        std::printf("FAIL %s\n", what);
        ++failures;
    }
}

static int sign(double v)
{
    return (v > 0.0) - (v < 0.0);
}

int main()
{
    // ---- 基本符号 ----
    {
        double a[2] = {0, 0}, b[2] = {1, 0}, c[2] = {0, 1};
        check(orient2d(a, b, c) > 0, "orient2d 明显 ccw > 0");
        check(orient2d(a, c, b) < 0, "orient2d 明显 cw < 0");
        double d[2] = {1, 1}, e[2] = {2, 2}, f[2] = {3, 3};
        check(orient2d(d, e, f) == 0, "orient2d 共线 == 0");
        double g[2] = {0, 0}, h[2] = {2, 0}, i[2] = {1, 1e-9};
        check(orient2d(g, h, i) > 0, "orient2d 微小正向 > 0");
    }

    // ---- 反对称性：交换 pb,pc 变号 ----
    {
        double a[2] = {0.3, -0.7}, b[2] = {1.2, 0.5}, c[2] = {-0.4, 0.9};
        check(sign(orient2d(a, b, c)) == -sign(orient2d(a, c, b)), "orient2d 交换 pb,pc 变号");
        check(orient2d(a, b, c) == orient2d(a, b, c), "orient2d 同输入可重复");
    }

    // ---- incircle：圆内/圆外/循环置换不变/共圆为零 ----
    {
        double a[2] = {1, 0}, b[2] = {0, 1}, c[2] = {-1, 0}; // ccw，外接圆为单位圆
        double inside[2] = {0, 0};
        double outside[2] = {2, 2};
        double onc[2] = {0, -1}; // 恰在圆上
        check(incircle(a, b, c, inside) > 0, "incircle 圆内 > 0");
        check(incircle(a, b, c, outside) < 0, "incircle 圆外 < 0");
        check(incircle(a, b, c, onc) == 0, "incircle 共圆 == 0");
        // abc 循环置换符号不变
        check(sign(incircle(a, b, c, inside)) == sign(incircle(b, c, a, inside)),
              "incircle 循环置换 (b,c,a) 不变");
        check(sign(incircle(a, b, c, outside)) == sign(incircle(c, a, b, outside)),
              "incircle 循环置换 (c,a,b) 不变");
        // 交换两个顶点（abc 变 cw）符号翻转
        check(sign(incircle(a, c, b, inside)) == -sign(incircle(a, b, c, inside)),
              "incircle 反转定向符号翻转");
        check(incircle(a, b, c, inside) == incircle(a, b, c, inside), "incircle 同输入可重复");
    }

    // ---- 毕达哥拉斯共圆点（3-4-5 型）：四点共圆恰为 0 ----
    {
        double a[2] = {3, 4}, b[2] = {-3, 4}, c[2] = {-3, -4}, d[2] = {3, -4};
        check(orient2d(a, b, c) > 0, "毕达哥拉斯组 abc 为 ccw");
        check(incircle(a, b, c, d) == 0, "毕达哥拉斯四点共圆 == 0");
        // 把 d 向外挪一点 → 圆外
        double d2[2] = {3, -4.000000000000001};
        check(incircle(a, b, c, d2) < 0, "共圆点外移后 < 0");
    }

    // ---- 近退化已知真值 ----
    {
        const double e40 = 1.0 / 1099511627776.0; // 2^-40
        double a[2] = {0, 0}, b[2] = {1, 0}, c[2] = {1 + e40, e40};
        // (b-a)x(c-a) = 1*2^-40 - 0 > 0
        check(orient2d(a, b, c) > 0, "近退化 orient2d(2^-40 高) > 0");
        double c2[2] = {1 + e40, -e40};
        check(orient2d(a, b, c2) < 0, "近退化 orient2d(-2^-40 高) < 0");
        // 共线但量级悬殊：滤波必然不确定，精确层须给出恰 0（全部精确可表示）
        const double e60 = 1.0 / 1152921504606846976.0; // 2^-60
        const double b60 = 1152921504606846976.0;       // 2^60
        double p[2] = {0, 0}, q[2] = {1, e60}, r[2] = {b60, 1};
        // q = (1,2^-60)，r = 2^60 * q = (2^60,1) → 严格共线
        check(orient2d(p, q, r) == 0, "巨量级比共线 == 0");
    }

    // ---- 随机 1e5 组一致性性质（符号稳定性）----
    {
        std::mt19937_64 rng(20261105);
        std::uniform_real_distribution<double> U(-1.0, 1.0);
        bool ok = true;
        for (int i = 0; i < 100000; ++i) {
            double a[2] = {U(rng), U(rng)}, b[2] = {U(rng), U(rng)};
            double c[2] = {U(rng), U(rng)}, d[2] = {U(rng), U(rng)};
            // orient2d 反对称 + 循环置换不变
            int s = sign(orient2d(a, b, c));
            if (s != -sign(orient2d(a, c, b)))
                ok = false;
            if (s != sign(orient2d(b, c, a)) || s != sign(orient2d(c, a, b)))
                ok = false;
            // incircle：abc 定向为 ccw 后符号与循环置换一致
            double ccwA[2], ccwB[2], ccwC[2];
            if (s >= 0) {
                ccwA[0] = a[0]; ccwA[1] = a[1];
                ccwB[0] = b[0]; ccwB[1] = b[1];
                ccwC[0] = c[0]; ccwC[1] = c[1];
            } else {
                ccwA[0] = a[0]; ccwA[1] = a[1];
                ccwB[0] = c[0]; ccwB[1] = c[1];
                ccwC[0] = b[0]; ccwC[1] = b[1];
            }
            int t = sign(incircle(ccwA, ccwB, ccwC, d));
            if (t != sign(incircle(ccwB, ccwC, ccwA, d)) ||
                t != sign(incircle(ccwC, ccwA, ccwB, d)))
                ok = false;
        }
        check(ok, "随机 1e5 组符号一致性（反对称/循环置换）");
    }

    if (failures == 0) {
        std::printf("predicates: 符号/不变量/共圆零值/近退化/随机一致性全部通过\n");
        return 0;
    }
    std::printf("predicates: %d 项失败\n", failures);
    return 1;
}
