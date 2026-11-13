#include "geoforge/qmesh/codec.h"

#include "geoforge/qmesh/geo.h"

#include <cstring>
#include <limits>

namespace geoforge::qmesh {

namespace {

// 显式小端读取器：任何越界/截断都返回 false。
struct Reader {
    const std::uint8_t* data = nullptr;
    std::size_t size = 0;
    std::size_t pos = 0;

    std::size_t remaining() const { return size - pos; }

    bool skip(std::size_t n)
    {
        if (remaining() < n) return false;
        pos += n;
        return true;
    }

    bool u8(std::uint8_t& v)
    {
        if (remaining() < 1) return false;
        v = data[pos++];
        return true;
    }

    bool u16(std::uint16_t& v)
    {
        if (remaining() < 2) return false;
        v = static_cast<std::uint16_t>(data[pos]) |
            static_cast<std::uint16_t>(static_cast<std::uint16_t>(data[pos + 1]) << 8);
        pos += 2;
        return true;
    }

    bool u32(std::uint32_t& v)
    {
        if (remaining() < 4) return false;
        v = static_cast<std::uint32_t>(data[pos]) |
            (static_cast<std::uint32_t>(data[pos + 1]) << 8) |
            (static_cast<std::uint32_t>(data[pos + 2]) << 16) |
            (static_cast<std::uint32_t>(data[pos + 3]) << 24);
        pos += 4;
        return true;
    }

    bool f32(float& v)
    {
        std::uint32_t bits = 0;
        if (!u32(bits)) return false;
        static_assert(sizeof(float) == sizeof(std::uint32_t));
        std::memcpy(&v, &bits, sizeof(v));
        return true;
    }

    bool f64(double& v)
    {
        if (remaining() < 8) return false;
        std::uint64_t bits = 0;
        for (int i = 0; i < 8; ++i) bits |= static_cast<std::uint64_t>(data[pos + i]) << (8 * i);
        pos += 8;
        static_assert(sizeof(double) == sizeof(std::uint64_t));
        std::memcpy(&v, &bits, sizeof(v));
        return true;
    }
};

// 显式小端写入器。
struct Writer {
    std::vector<std::uint8_t>& out;

    void u8(std::uint8_t v) { out.push_back(v); }

    void u16(std::uint16_t v)
    {
        out.push_back(static_cast<std::uint8_t>(v & 0xFFu));
        out.push_back(static_cast<std::uint8_t>((v >> 8) & 0xFFu));
    }

    void u32(std::uint32_t v)
    {
        for (int i = 0; i < 4; ++i) out.push_back(static_cast<std::uint8_t>((v >> (8 * i)) & 0xFFu));
    }

    void f32(float v)
    {
        std::uint32_t bits = 0;
        std::memcpy(&bits, &v, sizeof(bits));
        u32(bits);
    }

    void f64(double v)
    {
        std::uint64_t bits = 0;
        std::memcpy(&bits, &v, sizeof(bits));
        for (int i = 0; i < 8; ++i) out.push_back(static_cast<std::uint8_t>((bits >> (8 * i)) & 0xFFu));
    }
};

bool readHeader(Reader& r, Header& h)
{
    return r.f64(h.centerX) && r.f64(h.centerY) && r.f64(h.centerZ) &&
           r.f32(h.minimumHeight) && r.f32(h.maximumHeight) &&
           r.f64(h.boundingSphereCenterX) && r.f64(h.boundingSphereCenterY) &&
           r.f64(h.boundingSphereCenterZ) && r.f64(h.boundingSphereRadius) &&
           r.f64(h.horizonOcclusionPointX) && r.f64(h.horizonOcclusionPointY) &&
           r.f64(h.horizonOcclusionPointZ);
}

void writeHeader(Writer& w, const Header& h)
{
    w.f64(h.centerX);
    w.f64(h.centerY);
    w.f64(h.centerZ);
    w.f32(h.minimumHeight);
    w.f32(h.maximumHeight);
    w.f64(h.boundingSphereCenterX);
    w.f64(h.boundingSphereCenterY);
    w.f64(h.boundingSphereCenterZ);
    w.f64(h.boundingSphereRadius);
    w.f64(h.horizonOcclusionPointX);
    w.f64(h.horizonOcclusionPointY);
    w.f64(h.horizonOcclusionPointZ);
}

// zigzag + 增量解码一组 u16 顶点分量。
bool decodeVertexComponent(Reader& r, std::uint32_t count, std::vector<std::uint16_t>& out)
{
    if (r.remaining() < static_cast<std::size_t>(count) * 2u) return false;
    out.resize(count);
    std::int32_t acc = 0;
    for (std::uint32_t i = 0; i < count; ++i) {
        std::uint16_t raw = 0;
        if (!r.u16(raw)) return false;
        acc += zigzagDecode(raw);
        out[i] = static_cast<std::uint16_t>(acc);
    }
    return true;
}

// 高水位（high-water-mark）索引解码。
template <typename CodeT>
bool decodeIndices(Reader& r, std::size_t indexCount, std::vector<std::uint32_t>& out)
{
    if (r.remaining() < indexCount * sizeof(CodeT)) return false;
    out.resize(indexCount);
    std::uint32_t highest = 0;
    for (std::size_t i = 0; i < indexCount; ++i) {
        std::uint32_t code = 0;
        bool ok = false;
        if constexpr (sizeof(CodeT) == 2) {
            std::uint16_t v = 0;
            ok = r.u16(v);
            code = v;
        } else {
            ok = r.u32(code);
        }
        if (!ok) return false;
        // 码字可能为负数的位宽回绕（编码端 highest - index 截断到 CodeT），
        // 解码同样按码字位宽回绕还原。
        out[i] = static_cast<std::uint32_t>(static_cast<CodeT>(highest - code));
        if (code == 0) ++highest;
    }
    return true;
}

bool decodeEdgeIndices(Reader& r, std::vector<std::uint16_t>& out)
{
    std::uint16_t count = 0;
    if (!r.u16(count)) return false;
    if (r.remaining() < static_cast<std::size_t>(count) * 2u) return false;
    out.resize(count);
    for (std::uint16_t i = 0; i < count; ++i) {
        if (!r.u16(out[i])) return false;
    }
    return true;
}

void encodeVertexComponent(Writer& w, const std::vector<std::uint16_t>& values)
{
    std::int32_t prev = 0;
    for (std::uint16_t v : values) {
        const std::int32_t cur = v;
        w.u16(static_cast<std::uint16_t>(zigzagEncode(cur - prev)));
        prev = cur;
    }
}

// 高水位索引编码：code = highest - index，index == highest 时 highest 自增。
template <typename CodeT>
void encodeIndices(Writer& w, const std::vector<std::uint32_t>& indices)
{
    std::uint32_t highest = 0;
    for (std::uint32_t index : indices) {
        const std::uint32_t code = highest - index;
        if constexpr (sizeof(CodeT) == 2) {
            w.u16(static_cast<std::uint16_t>(code));
        } else {
            w.u32(code);
        }
        if (index == highest) ++highest;
    }
}

void encodeEdgeIndices(Writer& w, const std::vector<std::uint16_t>& edge)
{
    w.u32(static_cast<std::uint32_t>(edge.size()));
    for (std::uint16_t index : edge) w.u16(index);
}

template <typename IdxT>
bool allIndicesValid(const std::vector<IdxT>& indices, std::size_t vertexCount)
{
    for (IdxT index : indices) {
        if (static_cast<std::size_t>(index) >= vertexCount) return false;
    }
    return true;
}

}  // namespace

bool decode(const std::uint8_t* data, std::size_t size, Tile& out, std::string& err)
{
    err.clear();
    Tile tile;
    if (data == nullptr && size > 0) {
        err = "qmesh: null data pointer";
        return false;
    }

    Reader r{data, size, 0};

    if (!readHeader(r, tile.header)) {
        err = "qmesh: truncated header";
        return false;
    }

    std::uint32_t vertexCount = 0;
    if (!r.u32(vertexCount)) {
        err = "qmesh: truncated vertex count";
        return false;
    }
    // 顶点数据固定 6 字节/点，先做可行性检查避免恶意分配。
    if (r.remaining() < static_cast<std::size_t>(vertexCount) * 6u) {
        err = "qmesh: truncated vertex data";
        return false;
    }
    if (!decodeVertexComponent(r, vertexCount, tile.u) ||
        !decodeVertexComponent(r, vertexCount, tile.v) ||
        !decodeVertexComponent(r, vertexCount, tile.h)) {
        err = "qmesh: truncated vertex data";
        return false;
    }

    std::uint32_t triangleCount = 0;
    if (!r.u32(triangleCount)) {
        err = "qmesh: truncated triangle count";
        return false;
    }
    if (triangleCount > std::numeric_limits<std::uint32_t>::max() / 3u) {
        err = "qmesh: triangle count overflow";
        return false;
    }
    const std::size_t indexCount = static_cast<std::size_t>(triangleCount) * 3u;

    if (vertexCount > 65536u) {
        if (!decodeIndices<std::uint32_t>(r, indexCount, tile.indices)) {
            err = "qmesh: truncated 32-bit index data";
            return false;
        }
    } else {
        if (!decodeIndices<std::uint16_t>(r, indexCount, tile.indices)) {
            err = "qmesh: truncated 16-bit index data";
            return false;
        }
        // u16 索引数为奇数时补 2 字节，对齐 4 字节边界。
        if ((indexCount & 1u) != 0u && !r.skip(2)) {
            err = "qmesh: truncated index padding";
            return false;
        }
    }

    // Edge indices：u32 count + u16 元素（vertexCount <= 65536 时），与 Cesium 解码一致。
    auto tryDecodeEdge = [&](std::vector<std::uint16_t>& out) -> bool {
        const auto savedPos = r.pos;
        std::uint32_t count = 0;
        if (!r.u32(count)) { r.pos = savedPos; return false; }
        if (count > vertexCount || count > 4096) { r.pos = savedPos; return false; }
        if (r.remaining() < static_cast<std::size_t>(count) * 2u) {
            r.pos = savedPos; return false;
        }
        out.resize(count);
        for (std::uint16_t i = 0; i < count; ++i) {
            if (!r.u16(out[i]) || out[i] >= vertexCount) {
                r.pos = savedPos; return false;
            }
        }
        return true;
    };

    tryDecodeEdge(tile.westIndices);
    tryDecodeEdge(tile.southIndices);
    tryDecodeEdge(tile.eastIndices);
    tryDecodeEdge(tile.northIndices);

    // 扩展段：尽量读，读不动就 break
    while (r.remaining() > 0) {
        if (r.remaining() < 5) break;
        std::uint8_t extensionId = 0;
        std::uint32_t length = 0;
        const auto savedPos = r.pos;
        if (!r.u8(extensionId) || !r.u32(length)) break;
        if (length > r.remaining() || length > 16u * 1024u * 1024u) {
            r.pos = savedPos;
            break;
        }
        Extension ext;
        ext.extensionId = extensionId;
        ext.data.resize(length);
        if (length > 0) {
            std::memcpy(ext.data.data(), r.data + r.pos, length);
            r.pos += length;
        }
        tile.extensions.push_back(std::move(ext));
    }

    out = std::move(tile);
    return true;
}

bool decode(const std::vector<std::uint8_t>& data, Tile& out, std::string& err)
{
    return decode(data.data(), data.size(), out, err);
}

bool encode(const Tile& tile, std::vector<std::uint8_t>& out, std::string& err)
{
    err.clear();
    out.clear();

    const std::size_t vertexCount = tile.u.size();
    if (tile.v.size() != vertexCount || tile.h.size() != vertexCount) {
        err = "qmesh: u/v/h vertex arrays must have equal length";
        return false;
    }
    if (vertexCount > std::numeric_limits<std::uint32_t>::max()) {
        err = "qmesh: vertex count exceeds uint32";
        return false;
    }
    if (tile.indices.size() % 3u != 0u) {
        err = "qmesh: index count must be a multiple of 3";
        return false;
    }
    if (tile.indices.size() / 3u > std::numeric_limits<std::uint32_t>::max()) {
        err = "qmesh: triangle count exceeds uint32";
        return false;
    }
    if (!allIndicesValid(tile.indices, vertexCount) ||
        !allIndicesValid(tile.westIndices, vertexCount) ||
        !allIndicesValid(tile.southIndices, vertexCount) ||
        !allIndicesValid(tile.eastIndices, vertexCount) ||
        !allIndicesValid(tile.northIndices, vertexCount)) {
        err = "qmesh: index reference out of range (>= vertexCount)";
        return false;
    }

    Writer w{out};
    writeHeader(w, tile.header);

    w.u32(static_cast<std::uint32_t>(vertexCount));
    encodeVertexComponent(w, tile.u);
    encodeVertexComponent(w, tile.v);
    encodeVertexComponent(w, tile.h);

    w.u32(static_cast<std::uint32_t>(tile.indices.size() / 3u));
    if (vertexCount > 65536u) {
        encodeIndices<std::uint32_t>(w, tile.indices);
    } else {
        encodeIndices<std::uint16_t>(w, tile.indices);
        if ((tile.indices.size() & 1u) != 0u) {
            w.u16(0);  // 奇数 u16 索引补 2 字节对齐
        }
    }

    encodeEdgeIndices(w, tile.westIndices);
    encodeEdgeIndices(w, tile.southIndices);
    encodeEdgeIndices(w, tile.eastIndices);
    encodeEdgeIndices(w, tile.northIndices);

    // Extensions: u8 extensionId + u32 length + length bytes
    for (const auto& ext : tile.extensions) {
        w.u8(ext.extensionId);
        w.u32(static_cast<std::uint32_t>(ext.data.size()));
        for (auto byte : ext.data) w.u8(byte);
    }

    return true;
}

}  // namespace geoforge::qmesh
