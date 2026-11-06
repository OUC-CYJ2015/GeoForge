// GeoForge TIN C ABI：JSON 字符串进、JSON 字符串出，供非 C++ 宿主调用。
// 所有返回的 char* 由本库分配，调用方必须用 geoforge_tin_free_string 释放。
#pragma once

#ifdef __cplusplus
extern "C" {
#endif

// 返回静态常量版本字符串（形如 "0.2.0"），调用方不得释放。
const char* geoforge_tin_version(void);

// 约束三角化。
// 请求：{points, breaklines, holes, outerLoop, options}
// 响应：{"code":"Ok","message":"","data":{vertices,indices,topology,quality,constraints,warnings}}
char* geoforge_tin_triangulate(const char* request_json);

// 网格 LOD 简化。
// 请求：{vertices, indices, options:{maxErrorMeters,minEdgeMeters,maxCollapses}}
// 响应：{"code":"Ok","message":"","data":{vertices,indices,topology,quality,simplify,warnings}}
char* geoforge_tin_simplify(const char* request_json);

// 释放 triangulate/simplify 返回的字符串；传入 NULL 是安全的。
void geoforge_tin_free_string(char* s);

#ifdef __cplusplus
}
#endif
