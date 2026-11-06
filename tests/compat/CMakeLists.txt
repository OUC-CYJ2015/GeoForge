find_package(Python3 3.8 REQUIRED COMPONENTS Interpreter)

set(COMPAT_DIR ${CMAKE_CURRENT_SOURCE_DIR})
set(METRICS_DIR ${COMPAT_DIR}/metrics)
set(COMPARE_TOOL ${COMPAT_DIR}/compare_metrics.py)
set(CONTRACT_TOOL ${COMPAT_DIR}/validate_contract.py)

# 契约自检：作业/返回/事件样例 + 错误码一致性
add_test(NAME compat.contract COMMAND ${Python3_EXECUTABLE} ${CONTRACT_TOOL})

# 基线清单自检：用例集合、指标模板、已采集用例的指标完整性
add_test(NAME compat.baseline COMMAND ${Python3_EXECUTABLE} ${COMPAT_DIR}/validate_baseline.py)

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
