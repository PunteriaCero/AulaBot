#include "Protocol.h"
#include <ArduinoJson.h>

static std::string serialize(const JsonDocument& doc) {
    std::string out;
    serializeJson(doc, out);
    return out;
}

static std::string error(const char* code) {
    JsonDocument res;
    res["ok"] = false;
    res["error"] = code;
    return serialize(res);
}

std::string handleCommand(const std::string& line, const DeviceState& state, unsigned long nowMs) {
    JsonDocument req;
    if (deserializeJson(req, line)) return error("bad_json");

    const char* cmd = req["cmd"] | "";
    JsonDocument res;

    if (std::string(cmd) == "ping") {
        res["ok"] = true;
        res["pong"] = true;
    } else if (std::string(cmd) == "get_status") {
        res["ok"] = true;
        res["fw"] = FW_VERSION;
        res["schemaVersion"] = "1.0";
        res["configLoaded"] = state.configLoaded;
        res["safeMode"] = state.safeMode;
        res["uptimeMs"] = nowMs;
    } else if (std::string(cmd) == "set_config" || std::string(cmd) == "get_config" ||
               std::string(cmd) == "test_actuator" || std::string(cmd) == "read_sensor" ||
               std::string(cmd) == "stream_sensors" || std::string(cmd) == "safe_mode") {
        return error("not_implemented");
    } else {
        return error("unknown_cmd");
    }
    return serialize(res);
}
