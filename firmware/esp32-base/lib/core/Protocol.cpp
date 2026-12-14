#include "Protocol.h"

#include "Hash.h"
#include <ArduinoJson.h>
#include <set>

namespace {
constexpr size_t kMaxConfigBytes = 16 * 1024;
constexpr int kMaxGpio = 39;

std::string serialize(const JsonDocument& doc) {
    std::string out;
    serializeJson(doc, out);
    return out;
}

std::string error(const char* code, const char* detail = nullptr) {
    JsonDocument res;
    res["ok"] = false;
    res["error"] = code;
    if (detail) res["detail"] = detail;
    return serialize(res);
}

bool pinExposed(int pin, const std::string& chipFamily) {
    if (chipFamily == "ESP32") return pin <= kMaxGpio && pin != 37 && pin != 38;
    if (chipFamily == "ESP32-S2") {
        return (pin <= 17) || (pin >= 18 && pin <= 21) || pin == 26 || (pin >= 33 && pin <= 46);
    }
    if (chipFamily == "ESP32-S3") return pin <= 21 || (pin >= 35 && pin <= 48);
    if (chipFamily == "ESP32-C3") return pin <= 10 || (pin >= 18 && pin <= 21);
    if (chipFamily == "ESP32-C6") return pin <= 13 || (pin >= 15 && pin <= 23);
    return false;
}

bool safePin(int pin, bool output, const std::string& chipFamily) {
    if (pin < 0 || pin > 48 || !pinExposed(pin, chipFamily)) return false;
    if (chipFamily == "ESP32" && pin >= 6 && pin <= 11) return false;
    if (chipFamily == "ESP32-S2" && pin == 26) return false;
    if (chipFamily == "ESP32-S3" && pin >= 35 && pin <= 37) return false;
    if (chipFamily == "ESP32" && output && pin >= 34) return false;
    if ((chipFamily == "ESP32-S2" || chipFamily == "ESP32-S3") && output && pin == 46) return false;
    return true;
}

bool validId(const std::string& id) {
    if (id.empty() || id.size() > 32 || id[0] < 'a' || id[0] > 'z') return false;
    for (char character : id) {
        if ((character < 'a' || character > 'z') &&
            (character < '0' || character > '9') &&
            character != '_') return false;
    }
    return true;
}

bool readBool(JsonVariantConst value, bool fallback, bool& result) {
    if (value.isNull()) {
        result = fallback;
        return true;
    }
    if (!value.is<bool>()) return false;
    result = value.as<bool>();
    return true;
}

bool readString(JsonVariantConst value, std::string& result) {
    if (!value.is<const char*>()) return false;
    result = value.as<const char*>();
    return !result.empty();
}

bool buildConfiguration(const JsonVariantConst& config, DeviceState& candidate, std::string& errorCode) {
    if (!config.is<JsonObjectConst>() || config["schemaVersion"] != "1.0") {
        errorCode = "invalid_config";
        return false;
    }
    const JsonObjectConst device = config["device"].as<JsonObjectConst>();
    const JsonObjectConst wifi = device["wifi"].as<JsonObjectConst>();
    if (!device["name"].is<const char*>() || std::string(device["name"].as<const char*>()).empty() ||
        std::string(device["name"].as<const char*>()).size() > 32 ||
        !wifi["enabled"].is<bool>() || !wifi["ssid"].is<const char*>() || !wifi["password"].is<const char*>()) {
        errorCode = "invalid_config";
        return false;
    }

    const JsonArrayConst peripherals = config["peripherals"].as<JsonArrayConst>();
    const JsonArrayConst automations = config["automations"].as<JsonArrayConst>();
    if (peripherals.isNull() || peripherals.size() > 20 || automations.isNull() || automations.size() > 30) {
        errorCode = "invalid_config";
        return false;
    }

    std::set<std::string> ids;
    std::set<int> usedPins;
    DeviceState next;
    next.chipFamily = candidate.chipFamily;
    int buttonCount = 0;
    int ledCount = 0;

    for (JsonVariantConst item : peripherals) {
        if (!item.is<JsonObjectConst>()) {
            errorCode = "invalid_config";
            return false;
        }
        std::string id;
        if (!readString(item["id"], id) || !validId(id) || !item["name"].is<const char*>() ||
            std::string(item["name"].as<const char*>()).empty() ||
            std::string(item["name"].as<const char*>()).size() > 40 || !ids.insert(id).second) {
            errorCode = "invalid_config";
            return false;
        }
        const char* type = item["type"] | "";
        const char* role = item["role"] | "";
        const JsonObjectConst pins = item["pins"].as<JsonObjectConst>();
        if (std::string(type) == "button") {
            if (std::string(role) != "sensor") {
                errorCode = "invalid_config";
                return false;
            }
            int pin = -1;
            if (!pins["signal"].is<int>() || (pin = pins["signal"].as<int>(), !safePin(pin, false, next.chipFamily))) {
                errorCode = "pin_not_allowed";
                return false;
            }
            if (!usedPins.insert(pin).second || ++buttonCount > 1) {
                errorCode = "invalid_config";
                return false;
            }
            next.buttonId = id;
            next.buttonPin = pin;
            if (!readBool(item["config"]["activeLow"], true, next.buttonActiveLow) ||
                !readBool(item["config"]["internalPullup"], true, next.buttonInternalPullup)) {
                errorCode = "invalid_config";
                return false;
            }
            const JsonVariantConst debounce = item["config"]["debounceMs"];
            if (!debounce.isNull()) {
                if (!debounce.is<unsigned long>() || debounce.as<unsigned long>() < 1 ||
                    debounce.as<unsigned long>() > 1000) {
                    errorCode = "invalid_config";
                    return false;
                }
                next.debounceMs = debounce.as<unsigned long>();
            }
        } else if (std::string(type) == "led") {
            if (std::string(role) != "actuator") {
                errorCode = "invalid_config";
                return false;
            }
            int pin = -1;
            if (!pins["signal"].is<int>() || (pin = pins["signal"].as<int>(), !safePin(pin, true, next.chipFamily))) {
                errorCode = "pin_not_allowed";
                return false;
            }
            if (!usedPins.insert(pin).second || ++ledCount > 1) {
                errorCode = "invalid_config";
                return false;
            }
            next.ledId = id;
            next.ledPin = pin;
            if (!readBool(item["config"]["activeLow"], false, next.ledActiveLow)) {
                errorCode = "invalid_config";
                return false;
            }
        } else {
            const std::string unsupportedType = type;
            errorCode = unsupportedType == "servo" || unsupportedType == "ultrasonic" ||
                        unsupportedType == "dht" || unsupportedType == "buzzer" ||
                        unsupportedType == "i2c_display"
                ? "not_implemented"
                : "invalid_config";
            return false;
        }
    }

    if (buttonCount != 1 || ledCount != 1 || automations.size() > 1) {
        errorCode = automations.size() > 1 ? "not_implemented" : "invalid_config";
        return false;
    }
    if (automations.size() > 0) {
        const JsonObjectConst automation = automations[0].as<JsonObjectConst>();
        const JsonObjectConst trigger = automation["trigger"].as<JsonObjectConst>();
        const JsonArrayConst conditions = automation["conditions"].as<JsonArrayConst>();
        const JsonArrayConst actions = automation["actions"].as<JsonArrayConst>();
        std::string sourceId;
        const char* triggerKind = trigger["kind"] | "";
        if (!automation["id"].is<const char*>() ||
            !validId(automation["id"].as<const char*>()) ||
            !automation["name"].is<const char*>() ||
            std::string(automation["name"].as<const char*>()).empty() ||
            std::string(automation["name"].as<const char*>()).size() > 60 ||
            !automation["enabled"].is<bool>() || std::string(triggerKind) != "reading_changed" ||
            !readString(trigger["sourceId"], sourceId) || sourceId != next.buttonId ||
            !trigger["op"].is<const char*>() || std::string(trigger["op"].as<const char*>()) != "eq" ||
            !trigger["value"].is<bool>() || !trigger["value"].as<bool>() ||
            !automation["conditions"].is<JsonArrayConst>() || conditions.size() != 0 ||
            !automation["actions"].is<JsonArrayConst>() || actions.size() != 1) {
            errorCode = "not_implemented";
            return false;
        }
        const JsonObjectConst action = actions[0].as<JsonObjectConst>();
        std::string targetId;
        if (std::string(action["type"] | "") != "toggle_led" ||
            !readString(action["targetId"], targetId) || targetId != next.ledId) {
            errorCode = "not_implemented";
            return false;
        }
        next.automationEnabled = automation["enabled"].as<bool>();
    }

    next.configLoaded = true;
    candidate = next;
    return true;
}

bool getId(const JsonDocument& req, std::string& id) {
    return readString(req["id"], id);
}
}

bool loadConfiguration(const std::string& configJson, DeviceState& state, std::string& errorCode) {
    if (configJson.empty() || configJson.size() > kMaxConfigBytes) {
        errorCode = "invalid_config";
        return false;
    }
    JsonDocument config;
    if (deserializeJson(config, configJson)) {
        errorCode = "invalid_config";
        return false;
    }
    DeviceState candidate = state;
    if (!buildConfiguration(config.as<JsonVariantConst>(), candidate, errorCode)) return false;
    candidate.configJson = configJson;
    candidate.configHash = sha256Hex(configJson);
    candidate.safeMode = false;
    state = candidate;
    return true;
}

void updateButtonState(DeviceState& state, bool pressed, unsigned long nowMs) {
    if (!state.buttonStateInitialized) {
        state.buttonStateInitialized = true;
        state.stableButtonPressed = pressed;
        state.candidateButtonPressed = pressed;
        state.buttonCandidateSinceMs = nowMs;
        return;
    }
    if (pressed != state.candidateButtonPressed) {
        state.candidateButtonPressed = pressed;
        state.buttonCandidateSinceMs = nowMs;
        return;
    }
    if (pressed != state.stableButtonPressed &&
        nowMs - state.buttonCandidateSinceMs >= state.debounceMs) {
        state.stableButtonPressed = pressed;
        if (pressed && state.automationEnabled && !state.safeMode) state.ledOn = !state.ledOn;
    }
}

std::string handleCommand(
    const std::string& line,
    DeviceState& state,
    unsigned long nowMs,
    PersistConfig persistConfig,
    FormatStorage formatStorage
) {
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
        res["chipFamily"] = state.chipFamily;
        res["configLoaded"] = state.configLoaded;
        res["storageReady"] = state.storageReady;
        res["safeMode"] = state.safeMode;
        res["uptimeMs"] = nowMs;
    } else if (std::string(cmd) == "get_config_hash") {
        res["ok"] = true;
        res["configLoaded"] = state.configLoaded;
        if (state.configLoaded) res["configHash"] = state.configHash;
        else res["configHash"] = nullptr;
    } else if (std::string(cmd) == "get_runtime_state") {
        if (!state.configLoaded) return error("invalid_config");
        res["ok"] = true;
        res["buttonPressed"] = state.stableButtonPressed;
        res["ledOn"] = state.ledOn;
    } else if (std::string(cmd) == "set_config") {
        if (!req["config"].is<JsonObjectConst>()) return error("invalid_config");
        DeviceState candidate = state;
        std::string errorCode;
        if (!buildConfiguration(req["config"].as<JsonVariantConst>(), candidate, errorCode)) {
            return error(errorCode.c_str());
        }
        JsonDocument compactConfig;
        compactConfig.set(req["config"]);
        candidate.configJson = serialize(compactConfig);
        if (candidate.configJson.size() > kMaxConfigBytes) return error("invalid_config");
        candidate.configHash = sha256Hex(candidate.configJson);
        candidate.safeMode = true;
        candidate.storageReady = state.storageReady;
        if (!persistConfig) return error("not_implemented");
        if (!persistConfig(candidate.configJson)) return error("storage_error");
        state = candidate;
        res["ok"] = true;
        res["configHash"] = state.configHash;
    } else if (std::string(cmd) == "format_storage") {
        if (!req["confirm"].is<bool>() || !req["confirm"].as<bool>()) return error("invalid_config");
        if (state.configLoaded || state.storageReady) return error("format_not_required");
        if (!formatStorage) return error("not_implemented");
        if (!formatStorage()) return error("storage_error");
        state.storageReady = true;
        state.safeMode = true;
        res["ok"] = true;
    } else if (std::string(cmd) == "get_config") {
        if (!state.configLoaded) return error("invalid_config");
        JsonDocument config;
        if (deserializeJson(config, state.configJson)) return error("invalid_config");
        res["ok"] = true;
        res["config"] = config.as<JsonVariantConst>();
    } else if (std::string(cmd) == "safe_mode") {
        if (!req["enabled"].is<bool>()) return error("invalid_config");
        state.safeMode = req["enabled"].as<bool>();
        if (state.safeMode) state.ledOn = false;
        res["ok"] = true;
    } else if (std::string(cmd) == "test_actuator") {
        std::string id;
        if (!getId(req, id)) return error("invalid_config");
        if (!state.configLoaded || id != state.ledId) return error("unknown_id");
        if (!req["value"].is<bool>()) return error("invalid_config");
        state.ledOn = req["value"].as<bool>();
        res["ok"] = true;
    } else if (std::string(cmd) == "read_sensor") {
        std::string id;
        if (!getId(req, id)) return error("invalid_config");
        if (!state.configLoaded || id != state.buttonId) return error("unknown_id");
        res["ok"] = true;
        res["id"] = id;
        res["value"] = state.stableButtonPressed;
    } else if (std::string(cmd) == "stream_sensors") {
        return error("not_implemented");
    } else {
        return error("unknown_cmd");
    }
    return serialize(res);
}
