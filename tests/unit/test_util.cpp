// util 单元测试：split / replaceAll / format / trim、UTF-8↔UTF-16 往返、文件读写与目录遍历。
#include <util/file_utils.h>
#include <util/string_utils.h>
#include <util/utf8.h>

#include <chrono>
#include <cstdio>
#include <filesystem>
#include <string>
#include <vector>

static int failures = 0;

static void check(bool condition, const char* what)
{
    if (!condition) {
        std::printf("FAIL %s\n", what);
        ++failures;
    }
}

static void testSplit()
{
    // 多分隔符 + 空段跳过（同旧 splitString）
    const std::vector<std::string> parts = geoforge::split("a,b;;c d", ",; ");
    check(parts.size() == 4, "split 段数 == 4");
    if (parts.size() == 4) {
        check(parts[0] == "a" && parts[1] == "b" && parts[2] == "c" && parts[3] == "d",
              "split 内容正确");
    }

    // 全是分隔符 → 空
    check(geoforge::split(",,,", ",").empty(), "split 全分隔符得空数组");
    // 空串 / 空分隔符 → 空
    check(geoforge::split("", ",").empty(), "split 空串得空数组");
    check(geoforge::split("abc", "").empty(), "split 空分隔符得空数组");
    // 无分隔符 → 整串
    const std::vector<std::string> whole = geoforge::split("abc", ",");
    check(whole.size() == 1 && whole[0] == "abc", "split 无分隔符得整串");
    // 首尾分隔符不产生空段
    const std::vector<std::string> edges = geoforge::split(",a,b,", ",");
    check(edges.size() == 2 && edges[0] == "a" && edges[1] == "b", "split 首尾分隔符跳过空段");
}

static void testReplaceAll()
{
    std::string s = "hello world hello";
    geoforge::replaceAll(s, "hello", "hi");
    check(s == "hi world hi", "replaceAll 全局替换");

    // from 为空不动作
    const std::string before = s;
    geoforge::replaceAll(s, "", "x");
    check(s == before, "replaceAll from 为空不动作");

    // 重叠模式：从左到右不重叠替换
    std::string overlap = "aaaa";
    geoforge::replaceAll(overlap, "aa", "a");
    check(overlap == "aa", "replaceAll 重叠模式");

    // 替换为更长串
    std::string grow = "$CM/$CM";
    geoforge::replaceAll(grow, "$CM", "117.000000");
    check(grow == "117.000000/117.000000", "replaceAll 占位符替换");
}

static void testFormat()
{
    check(geoforge::format("%d-%s", 42, "x") == "42-x", "format 基本");
    check(geoforge::format("%.3f", 1.0 / 3.0) == "0.333", "format 浮点");
    check(geoforge::format(nullptr) == "", "format 空 fmt 得空串");

    // 长输出强制缓冲扩张
    const std::string longTail(5000, 'y');
    const std::string out = geoforge::format("x%s", longTail.c_str());
    check(out.size() == 5001 && out == "x" + longTail, "format 长字符串");
}

static void testTrim()
{
    check(geoforge::trim("  \t hi \r\n") == "hi", "trim 两端空白");
    check(geoforge::trim("").empty(), "trim 空串");
    check(geoforge::trim("   ").empty(), "trim 全空白");
    check(geoforge::trim("a b") == "a b", "trim 不动中间空白");
}

static void testUtf8()
{
    // ASCII + 中文 + emoji 往返
    const std::string src = "abc 中文 \xF0\x9F\x98\x80 end"; // U+1F600
    const std::u16string wide = geoforge::utf8ToUtf16(src);
    check(geoforge::utf16ToUtf8(wide) == src, "utf8->utf16->utf8 往返一致");

    // 代理对：U+1F600 → 0xD83D 0xDE00 两个码元
    const std::u16string emoji = geoforge::utf8ToUtf16("\xF0\x9F\x98\x80");
    check(emoji.size() == 2 && emoji[0] == 0xD83D && emoji[1] == 0xDE00, "emoji 展开为代理对");

    // BMP 字符单码元
    const std::u16string cjk = geoforge::utf8ToUtf16("中");
    check(cjk.size() == 1 && cjk[0] == 0x4E2D, "中文单码元");

    // 非法字节序列 → U+FFFD
    const std::u16string bad = geoforge::utf8ToUtf16("\xFF");
    check(bad.size() == 1 && bad[0] == 0xFFFD, "孤立非法字节得 U+FFFD");

    // 截断的三字节序列 → 逐字节替换
    const std::u16string trunc = geoforge::utf8ToUtf16("\xE4\xBD");
    check(trunc.size() == 2 && trunc[0] == 0xFFFD && trunc[1] == 0xFFFD, "截断序列逐字节 U+FFFD");

    // 孤立代理项 → U+FFFD（EF BF BD）
    std::u16string lone;
    lone.push_back(static_cast<char16_t>(0xD800));
    check(geoforge::utf16ToUtf8(lone) == "\xEF\xBF\xBD", "孤立高代理项得 U+FFFD");

    std::u16string loneLow;
    loneLow.push_back(static_cast<char16_t>(0xDC00));
    check(geoforge::utf16ToUtf8(loneLow) == "\xEF\xBF\xBD", "孤立低代理项得 U+FFFD");

    // 代理对逆向合并
    std::u16string pair;
    pair.push_back(static_cast<char16_t>(0xD83D));
    pair.push_back(static_cast<char16_t>(0xDE00));
    check(geoforge::utf16ToUtf8(pair) == "\xF0\x9F\x98\x80", "代理对合并回 4 字节 UTF-8");
}

static void testFile()
{
    namespace fs = std::filesystem;

    // 临时目录下建专属子目录，测完清理
    const long long stamp =
        std::chrono::steady_clock::now().time_since_epoch().count();
    const fs::path dir = fs::temp_directory_path() / ("geoforge_test_util_" + std::to_string(stamp));

    std::error_code ec;
    fs::create_directories(dir / "sub", ec);
    check(!ec, "创建临时目录");

    const fs::path fileA = dir / "a.txt";
    const fs::path fileB = dir / "sub" / "b.txt";
    const std::string content = "hello \xE4\xB8\x96\xE7\x95\x8C\nsecond line"; // 含 UTF-8 中文

    check(geoforge::writeFile(fileA.u8string(), content), "writeFile 成功");
    check(geoforge::writeFile(fileB.u8string(), content), "writeFile 子目录成功");

    std::string back;
    check(geoforge::readFile(fileA.u8string(), back), "readFile 成功");
    check(back == content, "readFile/writeFile 往返一致");

    // 读不存在的文件
    std::string missing = "keep";
    check(!geoforge::readFile((dir / "no_such_file").u8string(), missing), "readFile 不存在返回 false");
    check(missing.empty(), "readFile 失败清空 content");

    // 递归遍历应找到两个文件
    std::vector<std::string> paths;
    check(geoforge::traversalFile(dir.u8string(), paths), "traversalFile 成功");
    bool foundA = false, foundB = false;
    for (const std::string& p : paths) {
        if (fs::path(p) == fileA) foundA = true;
        if (fs::path(p) == fileB) foundB = true;
    }
    check(paths.size() == 2 && foundA && foundB, "traversalFile 递归找到全部文件");

    // 不存在的目录返回 false
    std::vector<std::string> none;
    check(!geoforge::traversalFile((dir / "no_such_dir").u8string(), none),
          "traversalFile 不存在目录返回 false");

    fs::remove_all(dir, ec);
}

int main()
{
    testSplit();
    testReplaceAll();
    testFormat();
    testTrim();
    testUtf8();
    testFile();

    if (failures == 0) {
        std::printf("util: 字符串 / UTF-8 / 文件工具测试全部通过\n");
        return 0;
    }
    std::printf("util: %d 项失败\n", failures);
    return failures;
}
