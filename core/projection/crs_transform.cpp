#include "crs_transform.h"

#include "util/string_utils.h"

#include <proj.h>

namespace geoforge {

struct CrsTransform::Impl {
    PJ_CONTEXT* context = nullptr;
    PJ* proj = nullptr;        // 经纬度 ↔ 投影
    PJ* projGeocent = nullptr; // 经纬度 ↔ 地心
    std::string error;

    Impl()
        : context(proj_context_create())
    {
    }

    ~Impl()
    {
        proj_destroy(proj);
        proj_destroy(projGeocent);
        proj_context_destroy(context);
    }

    Impl(const Impl&) = delete;
    Impl& operator=(const Impl&) = delete;

    // 取 PROJ 错误串；errno 为 0 时给兜底文案（同旧版）。
    void captureError(const char* fallback)
    {
        const int projError = proj_context_errno(context);
        if (projError == 0) {
            error = fallback;
        } else {
            // 旧版此处误传全局 errno，现修正为 proj_context_errno 的返回值
            error = proj_context_errno_string(context, projError);
        }
    }
};

CrsTransform::CrsTransform()
    : m_impl(new Impl())
{
}

CrsTransform::~CrsTransform() = default;
CrsTransform::CrsTransform(CrsTransform&&) noexcept = default;
CrsTransform& CrsTransform::operator=(CrsTransform&&) noexcept = default;

void CrsTransform::setSearchPath(const std::string& pathUtf8)
{
    if (pathUtf8.empty()) {
        return; // 空路径：交给 PROJ 默认搜索路径
    }
    const char* paths[] = {pathUtf8.c_str()};
    proj_context_set_search_paths(m_impl->context, 1, paths);
}

bool CrsTransform::init(CrsType targetCrs, double centralMeridian)
{
    // EPSG:4326 WGS84（源坐标系，WKT1，同旧版）
    const std::string sourceCrs =
        "GEOGCS[\"GCS_WGS_1984\","
        "DATUM[\"D_WGS_1984\","
        "SPHEROID[\"WGS_1984\",6378137.0,298.257223563]],"
        "PRIMEM[\"Greenwich\",0.0],"
        "UNIT[\"Degree\",0.0174532925199433]]";

    std::string targetCrsWkt;
    switch (targetCrs) {
    case CrsType::WGS84UTM:
        targetCrsWkt =
            "PROJCS[\"WGS_1984_UTM\","
            "GEOGCS[\"GCS_WGS_1984\","
            "DATUM[\"D_WGS_1984\","
            "SPHEROID[\"WGS_1984\",6378137.0,298.257223563]],"
            "PRIMEM[\"Greenwich\",0.0],"
            "UNIT[\"Degree\",0.0174532925199433]],"
            "PROJECTION[\"Transverse_Mercator\"],"
            "PARAMETER[\"False_Easting\",$FE],"
            "PARAMETER[\"False_Northing\",0.0],"
            "PARAMETER[\"Central_Meridian\",$CM],"
            "PARAMETER[\"Scale_Factor\",0.9996],"
            "PARAMETER[\"Latitude_Of_Origin\",0.0],"
            "UNIT[\"Meter\",1.0]]";
        break;
    case CrsType::CGCS2000:
        targetCrsWkt =
            "PROJCS[\"CGCS2000\","
            "GEOGCS[\"GCS_China_Geodetic_Coordinate_System_2000\","
            "DATUM[\"D_China_2000\","
            "SPHEROID[\"CGCS2000\",6378137.0,298.257222101]],"
            "PRIMEM[\"Greenwich\",0.0],"
            "UNIT[\"Degree\",0.0174532925199433]],"
            "PROJECTION[\"Gauss_Kruger\"],"
            "PARAMETER[\"False_Easting\",$FE],"
            "PARAMETER[\"False_Northing\",0.0],"
            "PARAMETER[\"Central_Meridian\",$CM],"
            "PARAMETER[\"Scale_Factor\",1.0],"
            "PARAMETER[\"Latitude_Of_Origin\",0.0],"
            "UNIT[\"Meter\",1.0]]";
        break;
    case CrsType::BEIJING1954:
        targetCrsWkt =
            "PROJCS[\"Beijing_1954\","
            "GEOGCS[\"GCS_Beijing_1954\","
            "DATUM[\"D_Beijing_1954\","
            "SPHEROID[\"Krasovsky_1940\",6378245.0,298.3]],"
            "PRIMEM[\"Greenwich\",0.0],"
            "UNIT[\"Degree\",0.0174532925199433]],"
            "PROJECTION[\"Gauss_Kruger\"],"
            "PARAMETER[\"False_Easting\",$FE],"
            "PARAMETER[\"False_Northing\",0.0],"
            "PARAMETER[\"Central_Meridian\",$CM],"
            "PARAMETER[\"Scale_Factor\",1.0],"
            "PARAMETER[\"Latitude_Of_Origin\",0.0],"
            "UNIT[\"Meter\",1.0]]";
        break;
    case CrsType::XIAN1980:
        targetCrsWkt =
            "PROJCS[\"Xian_1980\","
            "GEOGCS[\"GCS_Xian_1980\","
            "DATUM[\"D_Xian_1980\","
            "SPHEROID[\"Xian_1980\",6378140.0,298.257]],"
            "PRIMEM[\"Greenwich\",0.0],"
            "UNIT[\"Degree\",0.0174532925199433]],"
            "PROJECTION[\"Gauss_Kruger\"],"
            "PARAMETER[\"False_Easting\",$FE],"
            "PARAMETER[\"False_Northing\",0.0],"
            "PARAMETER[\"Central_Meridian\",$CM],"
            "PARAMETER[\"Scale_Factor\",1.0],"
            "PARAMETER[\"Latitude_Of_Origin\",0.0],"
            "UNIT[\"Meter\",1.0]]";
        break;
    case CrsType::VN2000:
        targetCrsWkt =
            "PROJCS[\"VN_2000\","
            "GEOGCS[\"GCS_VN_2000\","
            "DATUM[\"D_Vietnam_2000\","
            "SPHEROID[\"WGS_1984\",6378137.0,298.257223563]],"
            "PRIMEM[\"Greenwich\",0.0],"
            "UNIT[\"Degree\",0.0174532925199433]],"
            "PROJECTION[\"Transverse_Mercator\"],"
            "PARAMETER[\"False_Easting\",$FE],"
            "PARAMETER[\"False_Northing\",0.0],"
            "PARAMETER[\"Central_Meridian\",$CM],"
            "PARAMETER[\"Scale_Factor\",0.9999],"
            "PARAMETER[\"Latitude_Of_Origin\",0.0],"
            "UNIT[\"Meter\",1.0]]";
        break;
    }
    if (targetCrsWkt.empty()) {
        m_impl->error = "unknown CRS type";
        return false;
    }

    // 嵌入参数：假东固定 500000（同旧版），$FE/$CM 占位符替换
    replaceAll(targetCrsWkt, "$FE", std::to_string(500000.0));
    replaceAll(targetCrsWkt, "$CM", std::to_string(centralMeridian));

    PJ* raw = proj_create_crs_to_crs(m_impl->context, sourceCrs.c_str(), targetCrsWkt.c_str(), nullptr);
    if (raw == nullptr) {
        m_impl->captureError("Failed to create transformation object, reason unknown.\n");
        return false;
    }

    PJ* normalized = proj_normalize_for_visualization(m_impl->context, raw);
    proj_destroy(raw); // 旧版此处泄漏中间对象，现销毁
    if (normalized == nullptr) {
        m_impl->captureError("Failed to normalize transformation object, reason unknown.\n");
        return false;
    }

    // 地形坐标经纬度 ↔ 地心坐标转换对象（同旧版管道）
    PJ* geocent = proj_create_crs_to_crs(m_impl->context,
                                         "+proj=latlong +datum=WGS84",
                                         "+proj=geocent +datum=WGS84",
                                         nullptr);
    if (geocent == nullptr) {
        proj_destroy(normalized);
        m_impl->captureError("Failed to create Geocent transformation object, reason unknown.\n");
        return false;
    }

    proj_destroy(m_impl->proj);
    proj_destroy(m_impl->projGeocent);
    m_impl->proj = normalized;
    m_impl->projGeocent = geocent;
    m_impl->error.clear();
    return true;
}

bool CrsTransform::forward(double lonDeg, double latDeg, double& x, double& y) const
{
    if (m_impl->proj == nullptr) {
        return false;
    }
    const PJ_COORD a = proj_coord(lonDeg, latDeg, 0, 0);
    const PJ_COORD b = proj_trans(m_impl->proj, PJ_FWD, a);
    x = b.enu.e;
    y = b.enu.n;
    return true;
}

bool CrsTransform::inverse(double x, double y, double& lonDeg, double& latDeg) const
{
    if (m_impl->proj == nullptr) {
        return false;
    }
    const PJ_COORD a = proj_coord(x, y, 0, 0);
    const PJ_COORD b = proj_trans(m_impl->proj, PJ_INV, a);
    lonDeg = b.lp.lam;
    latDeg = b.lp.phi;
    return true;
}

bool CrsTransform::toGeocent(double lonDeg, double latDeg, double h, double& X, double& Y, double& Z) const
{
    if (m_impl->projGeocent == nullptr) {
        return false;
    }
    const PJ_COORD a = proj_coord(lonDeg, latDeg, h, 0);
    const PJ_COORD b = proj_trans(m_impl->projGeocent, PJ_FWD, a);
    X = b.xyz.x;
    Y = b.xyz.y;
    Z = b.xyz.z;
    return true;
}

bool CrsTransform::toLonglat(double X, double Y, double Z, double& lonDeg, double& latDeg, double& h) const
{
    if (m_impl->projGeocent == nullptr) {
        return false;
    }
    const PJ_COORD a = proj_coord(X, Y, Z, 0);
    const PJ_COORD b = proj_trans(m_impl->projGeocent, PJ_INV, a);
    lonDeg = b.lpz.lam;
    latDeg = b.lpz.phi;
    h = b.lpz.z;
    return true;
}

const std::string& CrsTransform::error() const
{
    return m_impl->error;
}

} // namespace geoforge
