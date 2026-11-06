#pragma once
#include "geoforge/job/job_context.h"
#include <memory>
#include <string>

namespace geoforge::pipeline {

class IEventSink {
public:
    virtual ~IEventSink() = default;
    virtual void writeEvent(const geoforge::job::Event& e) = 0;
    virtual void close() = 0;
};

std::unique_ptr<IEventSink> makeJsonlSink(const std::string& filePath);
std::unique_ptr<IEventSink> makeStdoutSink();

}
