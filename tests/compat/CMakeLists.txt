find_package(Python3 3.8 REQUIRED COMPONENTS Interpreter)

set(COMPAT_DIR ${CMAKE_CURRENT_SOURCE_DIR})
set(METRICS_DIR ${COMPAT_DIR}/metrics)
set(COMPARE_TOOL ${COMPAT_DIR}/compare_metrics.py)

# 指标对比自检：候选在容差内应通过
add_test(NAME compat.metrics.tolerance
  COMMAND ${Python3_EXECUTABLE} ${COMPARE_TOOL}
          ${METRICS_DIR}/sample-baseline.json
          ${METRICS_DIR}/sample-candidate.json
          --atol 1e-3 --rtol 1e-3)

# 指标对比自检：明显回归必须被识别为失败
add_test(NAME compat.metrics.regression
  COMMAND ${Python3_EXECUTABLE} ${COMPARE_TOOL}
          ${METRICS_DIR}/sample-baseline.json
          ${METRICS_DIR}/sample-regression.json
          --atol 1e-3 --rtol 1e-3)
set_tests_properties(compat.metrics.regression PROPERTIES WILL_FAIL TRUE)
