# 性能基准测试：只依赖 geoforge_tin，STANDALONE_ONLY 模式也包含。
if(TARGET geoforge_tin)
  add_executable(geoforge_bench_cdt bench_cdt.cpp)
  target_link_libraries(geoforge_bench_cdt PRIVATE geoforge_tin)
  add_test(NAME bench.cdt COMMAND $<TARGET_FILE:geoforge_bench_cdt>)
  set_tests_properties(bench.cdt PROPERTIES LABELS benchmark)
endif()
