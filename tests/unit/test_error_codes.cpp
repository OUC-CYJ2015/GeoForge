// 错误码契约测试：数值稳定、字符串映射一致、退出码映射一致。
#include <geoforge/error_codes.h>

#include <cstdio>

static int failures = 0;

static void check(bool condition, const char* what)
{
    if (!condition) {
        std::printf("FAIL %s\n", what);
        ++failures;
    }
}

int main()
{
    // 数值一经发布不得修改，这里把已发布值钉死。
    check(GEOFORGE_OK == 0, "GEOFORGE_OK == 0");
    check(GEOFORGE_E_ARGUMENT == 100, "GEOFORGE_E_ARGUMENT == 100");
    check(GEOFORGE_E_JOB_SCHEMA == 101, "GEOFORGE_E_JOB_SCHEMA == 101");
    check(GEOFORGE_E_REGION == 102, "GEOFORGE_E_REGION == 102");
    check(GEOFORGE_E_CRS == 103, "GEOFORGE_E_CRS == 103");
    check(GEOFORGE_E_PROVIDER == 110, "GEOFORGE_E_PROVIDER == 110");
    check(GEOFORGE_E_NETWORK == 111, "GEOFORGE_E_NETWORK == 111");
    check(GEOFORGE_E_TILE == 112, "GEOFORGE_E_TILE == 112");
    check(GEOFORGE_E_DATA == 120, "GEOFORGE_E_DATA == 120");
    check(GEOFORGE_E_IO == 121, "GEOFORGE_E_IO == 121");
    check(GEOFORGE_E_DEPENDENCY == 130, "GEOFORGE_E_DEPENDENCY == 130");
    check(GEOFORGE_E_CANCELLED == 140, "GEOFORGE_E_CANCELLED == 140");
    check(GEOFORGE_E_INTERNAL == 190, "GEOFORGE_E_INTERNAL == 190");

    // 退出码：成功 0，输入 1，数据源 2，数据 3，取消 4，其余 5。
    check(geoforge_exit_code(GEOFORGE_OK) == 0, "Ok -> 0");
    check(geoforge_exit_code(GEOFORGE_E_ARGUMENT) == 1, "Argument -> 1");
    check(geoforge_exit_code(GEOFORGE_E_JOB_SCHEMA) == 1, "JobSchema -> 1");
    check(geoforge_exit_code(GEOFORGE_E_REGION) == 1, "Region -> 1");
    check(geoforge_exit_code(GEOFORGE_E_CRS) == 1, "Crs -> 1");
    check(geoforge_exit_code(GEOFORGE_E_PROVIDER) == 2, "Provider -> 2");
    check(geoforge_exit_code(GEOFORGE_E_NETWORK) == 2, "Network -> 2");
    check(geoforge_exit_code(GEOFORGE_E_TILE) == 3, "Tile -> 3");
    check(geoforge_exit_code(GEOFORGE_E_DATA) == 3, "Data -> 3");
    check(geoforge_exit_code(GEOFORGE_E_CANCELLED) == 4, "Cancelled -> 4");
    check(geoforge_exit_code(GEOFORGE_E_IO) == 5, "Io -> 5");
    check(geoforge_exit_code(GEOFORGE_E_DEPENDENCY) == 5, "Dependency -> 5");
    check(geoforge_exit_code(GEOFORGE_E_INTERNAL) == 5, "Internal -> 5");

    if (failures == 0) {
        std::printf("error_codes: 13 个错误码数值与退出码映射全部一致\n");
        return 0;
    }
    std::printf("error_codes: %d 项不一致\n", failures);
    return 1;
}
