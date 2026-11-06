#include "geoforge/pipeline/event_sink.h"
#include <fstream>
#include <iostream>
#include <nlohmann/json.hpp>

using json = nlohmann::json;

namespace geoforge::pipeline {

static json eventToJson(const geoforge::job::Event& e) {
    json j;
    j["seq"] = e.seq;
    j["ts"] = e.ts;
    j["level"] = e.level;
    j["phase"] = e.phase;
    j["message"] = e.message;
    j["progress"] = e.progress;
    return j;
}

class JsonlSink : public IEventSink {
public:
    explicit JsonlSink(const std::string& path) : f_(path, std::ios::out | std::ios::app) {}
    void writeEvent(const geoforge::job::Event& e) override {
        if (f_.is_open()) {
            f_ << eventToJson(e).dump() << '\n';
            f_.flush();
        }
    }
    void close() override {
        if (f_.is_open()) f_.close();
    }
private:
    std::ofstream f_;
};

class StdoutSink : public IEventSink {
public:
    void writeEvent(const geoforge::job::Event& e) override {
        std::cout << eventToJson(e).dump() << '\n';
        std::cout.flush();
    }
    void close() override { /* no-op */ }
};

std::unique_ptr<IEventSink> makeJsonlSink(const std::string& filePath) {
    return std::make_unique<JsonlSink>(filePath);
}

std::unique_ptr<IEventSink> makeStdoutSink() {
    return std::make_unique<StdoutSink>();
}

} // namespace geoforge::pipeline
