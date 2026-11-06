#ifndef GEOFORGE_ERROR_CODES_H
#define GEOFORGE_ERROR_CODES_H

#ifdef __cplusplus
extern "C" {
#endif

/*
 * GeoForge 稳定错误码（Phase 0 固化契约）。
 *
 * 约定：
 * - 数值一经发布不得修改，新增错误码只能追加，不得复用已废弃数值。
 * - JSON 返回值中的 code 字符串与枚举同名（去掉 GEOFORGE_ 前缀），例如
 *   GEOFORGE_E_JOB_SCHEMA 对应 "JobSchema"，成功对应 "Ok"。
 * - 该头文件只依赖标准 C，可被 C ABI 调用方直接包含。
 */
typedef enum geoforge_error_code {
    GEOFORGE_OK = 0,

    /* 调用方输入错误：映射到命令行退出码 1 */
    GEOFORGE_E_ARGUMENT = 100,      /* 参数缺失或取值非法 */
    GEOFORGE_E_JOB_SCHEMA = 101,    /* 作业 JSON 不符合契约 */
    GEOFORGE_E_REGION = 102,        /* 区域退化、自交或点数不足 */
    GEOFORGE_E_CRS = 103,           /* 坐标系或中央子午线不支持 */

    /* 外部数据源问题：映射到命令行退出码 2 */
    GEOFORGE_E_PROVIDER = 110,      /* 数据源不可用或鉴权失败 */
    GEOFORGE_E_NETWORK = 111,       /* 连接超时、代理或 TLS 失败 */

    /* 数据与产物问题 */
    GEOFORGE_E_TILE = 112,          /* 瓦片缺失或解码失败，退出码 3 */
    GEOFORGE_E_DATA = 120,          /* 输入数据格式错误，退出码 3 */
    GEOFORGE_E_IO = 121,            /* 磁盘写入、权限或路径冲突，退出码 5 */
    GEOFORGE_E_DEPENDENCY = 130,    /* 缺少 proj.db / EGM2008 / GDAL 等，退出码 5 */

    /* 生命周期与兜底 */
    GEOFORGE_E_CANCELLED = 140,     /* 作业被取消，退出码 4 */
    GEOFORGE_E_INTERNAL = 190       /* 未分类内部错误，退出码 5 */
} geoforge_error_code;

/* 把错误码归一到命令行退出码，见 README §9。 */
static inline int geoforge_exit_code(geoforge_error_code code)
{
    if (code == GEOFORGE_OK) {
        return 0;
    }
    switch (code) {
    case GEOFORGE_E_ARGUMENT:
    case GEOFORGE_E_JOB_SCHEMA:
    case GEOFORGE_E_REGION:
    case GEOFORGE_E_CRS:
        return 1;
    case GEOFORGE_E_PROVIDER:
    case GEOFORGE_E_NETWORK:
        return 2;
    case GEOFORGE_E_TILE:
    case GEOFORGE_E_DATA:
        return 3;
    case GEOFORGE_E_CANCELLED:
        return 4;
    default:
        return 5;
    }
}

/* 错误码的契约名称（与 JSON result.code 一致），供 CLI 与 C ABI 共用。 */
static inline const char* geoforge_error_code_name(geoforge_error_code code)
{
    switch (code) {
    case GEOFORGE_OK:             return "Ok";
    case GEOFORGE_E_ARGUMENT:     return "Argument";
    case GEOFORGE_E_JOB_SCHEMA:   return "JobSchema";
    case GEOFORGE_E_REGION:       return "Region";
    case GEOFORGE_E_CRS:          return "Crs";
    case GEOFORGE_E_PROVIDER:     return "Provider";
    case GEOFORGE_E_NETWORK:      return "Network";
    case GEOFORGE_E_TILE:         return "Tile";
    case GEOFORGE_E_DATA:         return "Data";
    case GEOFORGE_E_IO:           return "Io";
    case GEOFORGE_E_DEPENDENCY:   return "Dependency";
    case GEOFORGE_E_CANCELLED:    return "Cancelled";
    case GEOFORGE_E_INTERNAL:     return "Internal";
    }
    return "Internal";
}

#ifdef __cplusplus
}
#endif

#endif /* GEOFORGE_ERROR_CODES_H */
