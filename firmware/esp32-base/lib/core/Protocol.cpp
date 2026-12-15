#include "Protocol.h"

#include "Hash.h"
#include <ArduinoJson.h>
#include <algorithm>
#include <cmath>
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

bool pinExposed(int pin, const std::string& boardProfileId) {
    if (boardProfileId == "esp32-devkitc-v4") return pin <= kMaxGpio && pin != 37 && pin != 38;
    if (boardProfileId == "esp32-s2-devkitm-1-n4r2") {
        return (pin <= 17) || (pin >= 18 && pin <= 21) || pin == 26 || (pin >= 33 && pin <= 46);
    }
    if (boardProfileId == "esp32-s3-devkitc-1-v1-1-n16r8") return pin <= 21 || (pin >= 35 && pin <= 48);
    if (boardProfileId == "esp32-c3-devkitm-1-v1-mini-1") return pin <= 10 || (pin >= 18 && pin <= 21);
    if (boardProfileId == "esp32-c6-devkitc-1-v1-2") return pin <= 13 || (pin >= 15 && pin <= 23);
    return false;
}

bool inputOnlyPin(int pin, const std::string& boardProfileId) {
    if (boardProfileId == "esp32-devkitc-v4") return pin >= 34 && pin <= 39;
    if (boardProfileId == "esp32-s2-devkitm-1-n4r2" ||
        boardProfileId == "esp32-s3-devkitc-1-v1-1-n16r8") return pin == 46;
    return false;
}

bool safePin(int pin, bool output, const std::string& boardProfileId) {
    if (pin < 0 || pin > 48 || !pinExposed(pin, boardProfileId)) return false;
    if (boardProfileId == "esp32-devkitc-v4" && pin >= 6 && pin <= 11) return false;
    if (boardProfileId == "esp32-s2-devkitm-1-n4r2" && pin == 26) return false;
    if (boardProfileId == "esp32-s3-devkitc-1-v1-1-n16r8" && pin >= 35 && pin <= 37) return false;
    if (output && inputOnlyPin(pin, boardProfileId)) return false;
    return true;
}

bool adc1Pin(int pin, const std::string& boardProfileId) {
    if (boardProfileId == "esp32-devkitc-v4") return pin == 32 || pin == 33 || (pin >= 34 && pin <= 36) || pin == 39;
    if (boardProfileId == "esp32-s2-devkitm-1-n4r2" ||
        boardProfileId == "esp32-s3-devkitc-1-v1-1-n16r8") return pin >= 1 && pin <= 10;
    if (boardProfileId == "esp32-c3-devkitm-1-v1-mini-1") return pin >= 0 && pin <= 4;
    if (boardProfileId == "esp32-c6-devkitc-1-v1-2") return pin >= 0 && pin <= 6;
    return false;
}

unsigned int pwmChannelLimit(const std::string& boardProfileId) {
    if (boardProfileId == "esp32-devkitc-v4") return 16;
    if (boardProfileId == "esp32-s2-devkitm-1-n4r2" ||
        boardProfileId == "esp32-s3-devkitc-1-v1-1-n16r8") return 8;
    return 6;
}

bool isAnalogType(const std::string& type) {
    return type == "potentiometer" || type == "photoresistor";
}

bool isDhtType(const std::string& type) {
    return type == "dht" || type == "dht11";
}

bool isBuzzerType(const std::string& type) {
    return type == "buzzer" || type == "passive_buzzer";
}

bool isSensorType(const std::string& type) {
    return type == "button" || type == "ultrasonic" || isDhtType(type) || isAnalogType(type);
}

std::string projectConfigHash(const std::string& configJson) {
    JsonDocument config;
    if (deserializeJson(config, configJson)) return "";
    JsonObject wifi = config["device"]["wifi"].as<JsonObject>();
    if (wifi.isNull()) return "";
    wifi["enabled"] = false;
    wifi["ssid"] = "";
    wifi["password"] = "";
    return sha256Hex(serialize(config));
}

bool isActuatorType(const std::string& type) {
    return type == "led" || type == "servo" || isBuzzerType(type);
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
    const std::string wifiSsid = wifi["ssid"] | "";
    const std::string wifiPassword = wifi["password"] | "";
    if (!device["name"].is<const char*>() || std::string(device["name"].as<const char*>()).empty() ||
        std::string(device["name"].as<const char*>()).size() > 32 ||
        !wifi["enabled"].is<bool>() || !wifi["ssid"].is<const char*>() || !wifi["password"].is<const char*>()) {
        errorCode = "invalid_config";
        return false;
    }
    if (wifiSsid.size() > 32 || wifiPassword.size() > 64 ||
        (!wifiPassword.empty() && wifiPassword.size() < 8) ||
        (wifi["enabled"].as<bool>() && wifiSsid.empty())) {
        errorCode = "invalid_config";
        return false;
    }

    const JsonArrayConst peripherals = config["peripherals"].as<JsonArrayConst>();
    const JsonArrayConst automations = config["automations"].as<JsonArrayConst>();
    if (peripherals.isNull() || peripherals.size() > 20 || automations.isNull() || automations.size() > 30) {
        errorCode = "invalid_config";
        return false;
    }

    if (!boardProfileMatchesFamily(candidate.boardProfileId, candidate.chipFamily)) {
        errorCode = "board_profile_mismatch";
        return false;
    }

    std::set<std::string> ids;
    std::set<int> usedPins;
    DeviceState next;
    next.chipFamily = candidate.chipFamily;
    next.boardProfileId = candidate.boardProfileId;
    next.boardProfileStored = candidate.boardProfileStored;
    next.wifiEnabled = wifi["enabled"].as<bool>();
    next.wifiSsid = wifiSsid;
    next.wifiPassword = wifiPassword;
    next.wifiStatus = candidate.wifiStatus;
    next.wifiCurrentSsid = candidate.wifiCurrentSsid;
    next.wifiIp = candidate.wifiIp;
    next.wifiError = candidate.wifiError;
    next.wifiScanStatus = candidate.wifiScanStatus;
    next.wifiScanError = candidate.wifiScanError;
    next.wifiScanRequested = candidate.wifiScanRequested;
    next.wifiNetworks = candidate.wifiNetworks;
    unsigned int pwmUsers = 0;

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
        const std::string type = item["type"] | "";
        const std::string role = item["role"] | "";
        const JsonObjectConst pins = item["pins"].as<JsonObjectConst>();
        if (type == "i2c_display") {
            errorCode = "not_implemented";
            return false;
        }
        if (!isSensorType(type) && !isActuatorType(type)) {
            errorCode = "invalid_config";
            return false;
        }
        const std::string expectedRole = isActuatorType(type) ? "actuator" : "sensor";
        if (role != expectedRole || pins.isNull()) {
            errorCode = "invalid_config";
            return false;
        }

        PeripheralState peripheral;
        peripheral.id = id;
        peripheral.type = type;
        const bool ultrasonic = type == "ultrasonic";
        const unsigned int expectedPinCount = ultrasonic ? 2 : 1;
        if (pins.size() != expectedPinCount) {
            errorCode = "invalid_config";
            return false;
        }
        if (!item["config"].isNull() && !item["config"].is<JsonObjectConst>()) {
            errorCode = "invalid_config";
            return false;
        }
        const JsonObjectConst settings = item["config"].as<JsonObjectConst>();
        if (ultrasonic) {
            if (!pins["trig"].is<int>() || !pins["echo"].is<int>()) {
                errorCode = "invalid_config";
                return false;
            }
            peripheral.trigPin = pins["trig"].as<int>();
            peripheral.echoPin = pins["echo"].as<int>();
        } else {
            if (!pins["signal"].is<int>()) {
                errorCode = "invalid_config";
                return false;
            }
            peripheral.signalPin = pins["signal"].as<int>();
        }

        const auto validatePin = [&](int pin, bool output) -> bool {
            if (!safePin(pin, output, next.boardProfileId)) return false;
            return usedPins.insert(pin).second;
        };
        if (ultrasonic) {
            if (!validatePin(peripheral.trigPin, true) || !validatePin(peripheral.echoPin, false)) {
                errorCode = "pin_not_allowed";
                return false;
            }
        } else {
            const bool output = isActuatorType(type) || isDhtType(type);
            if (!validatePin(peripheral.signalPin, output)) {
                errorCode = "pin_not_allowed";
                return false;
            }
            if (isAnalogType(type) && !adc1Pin(peripheral.signalPin, next.boardProfileId)) {
                errorCode = "pin_not_analog";
                return false;
            }
        }
        if (type == "button") {
            peripheral.activeLow = true;
            peripheral.internalPullup = true;
            if (!readBool(settings["activeLow"], true, peripheral.activeLow) ||
                !readBool(settings["internalPullup"], true, peripheral.internalPullup)) {
                errorCode = "invalid_config";
                return false;
            }
            const JsonVariantConst debounce = settings["debounceMs"];
            if (!debounce.isNull()) {
                if (!debounce.is<unsigned long>() || debounce.as<unsigned long>() < 1 ||
                    debounce.as<unsigned long>() > 1000) {
                    errorCode = "invalid_config";
                    return false;
                }
                peripheral.debounceMs = debounce.as<unsigned long>();
            }
            if (next.buttonId.empty()) {
                next.buttonId = id;
                next.buttonPin = peripheral.signalPin;
                next.buttonActiveLow = peripheral.activeLow;
                next.buttonInternalPullup = peripheral.internalPullup;
                next.debounceMs = peripheral.debounceMs;
            }
        } else if (type == "led") {
            if (!readBool(settings["activeLow"], false, peripheral.activeLow)) {
                errorCode = "invalid_config";
                return false;
            }
            if (next.ledId.empty()) {
                next.ledId = id;
                next.ledPin = peripheral.signalPin;
                next.ledActiveLow = peripheral.activeLow;
            }
        } else if (type == "servo" || isBuzzerType(type)) {
            ++pwmUsers;
            peripheral.servoAngle = 90;
        } else if (type == "ultrasonic" || isDhtType(type) || isAnalogType(type)) {
            if (isDhtType(type)) peripheral.signalPin = pins["signal"].as<int>();
        }
        next.peripherals.push_back(peripheral);
    }

    if (pwmUsers > pwmChannelLimit(next.boardProfileId)) {
        errorCode = "resource_limit";
        return false;
    }
    if (automations.size() > 1) {
        errorCode = "not_implemented";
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
            next.buttonId.empty() || next.ledId.empty() ||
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

bool boardProfileMatchesFamily(const std::string& boardProfileId, const std::string& chipFamily) {
    if (boardProfileId == "esp32-devkitc-v4") return chipFamily == "ESP32";
    if (boardProfileId == "esp32-s2-devkitm-1-n4r2") return chipFamily == "ESP32-S2";
    if (boardProfileId == "esp32-s3-devkitc-1-v1-1-n16r8") return chipFamily == "ESP32-S3";
    if (boardProfileId == "esp32-c3-devkitm-1-v1-mini-1") return chipFamily == "ESP32-C3";
    if (boardProfileId == "esp32-c6-devkitc-1-v1-2") return chipFamily == "ESP32-C6";
    return false;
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

void updatePeripheralButtonState(DeviceState& state, PeripheralState& peripheral, bool pressed, unsigned long nowMs) {
    if (!peripheral.buttonStateInitialized) {
        peripheral.buttonStateInitialized = true;
        peripheral.stableButtonPressed = pressed;
        peripheral.candidateButtonPressed = pressed;
        peripheral.buttonCandidateSinceMs = nowMs;
    } else {
        if (pressed != peripheral.candidateButtonPressed) {
            peripheral.candidateButtonPressed = pressed;
            peripheral.buttonCandidateSinceMs = nowMs;
        } else if (pressed != peripheral.stableButtonPressed &&
                   nowMs - peripheral.buttonCandidateSinceMs >= peripheral.debounceMs) {
            peripheral.stableButtonPressed = pressed;
            if (peripheral.id == state.buttonId && pressed &&
                state.automationEnabled && !state.safeMode) {
                state.ledOn = !state.ledOn;
                for (PeripheralState& item : state.peripherals) {
                    if (item.id == state.ledId) item.actuatorOn = state.ledOn;
                }
            }
        }
    }
    peripheral.booleanReading = peripheral.stableButtonPressed;
    peripheral.hasReading = true;
    if (peripheral.id == state.buttonId) {
        state.buttonStateInitialized = peripheral.buttonStateInitialized;
        state.stableButtonPressed = peripheral.stableButtonPressed;
        state.candidateButtonPressed = peripheral.candidateButtonPressed;
        state.buttonCandidateSinceMs = peripheral.buttonCandidateSinceMs;
    }
}

std::string sensorEventJson(const DeviceState& state) {
    JsonDocument event;
    event["event"] = "sensors";
    JsonObject values = event["values"].to<JsonObject>();
    for (const PeripheralState& peripheral : state.peripherals) {
        if (!isSensorType(peripheral.type)) continue;
        if (peripheral.type == "button") {
            values[peripheral.id] = peripheral.booleanReading;
        } else if (!peripheral.hasReading) {
            values[peripheral.id] = nullptr;
        } else if (isDhtType(peripheral.type)) {
            JsonObject reading = values[peripheral.id].to<JsonObject>();
            reading["temperatureC"] = peripheral.reading;
            reading["humidityPct"] = peripheral.humidityPct;
        } else {
            values[peripheral.id] = peripheral.reading;
        }
    }
    return serialize(event);
}

void expireActuatorTests(DeviceState& state, unsigned long nowMs) {
    for (PeripheralState& peripheral : state.peripherals) {
        if (peripheral.type == "servo" && peripheral.servoTestUntilMs != 0 &&
            static_cast<long>(nowMs - peripheral.servoTestUntilMs) >= 0) {
            peripheral.servoAngle = 90;
            peripheral.servoTestUntilMs = 0;
            peripheral.actuatorOn = false;
        }
        if (isBuzzerType(peripheral.type) && peripheral.buzzerUntilMs != 0 &&
            static_cast<long>(nowMs - peripheral.buzzerUntilMs) >= 0) {
            peripheral.buzzerUntilMs = 0;
            peripheral.actuatorOn = false;
        }
    }
}

std::string handleCommand(
    const std::string& line,
    DeviceState& state,
    unsigned long nowMs,
    PersistConfig persistConfig,
    FormatStorage formatStorage,
    PersistBoardProfile persistBoardProfile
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
        res["boardProfileId"] = state.boardProfileId;
        res["boardProfileStored"] = state.boardProfileStored;
        res["configLoaded"] = state.configLoaded;
        res["storageReady"] = state.storageReady;
        res["safeMode"] = state.safeMode;
        res["uptimeMs"] = nowMs;
    } else if (std::string(cmd) == "set_board_profile") {
        std::string boardProfileId;
        if (!readString(req["boardProfileId"], boardProfileId) ||
            !boardProfileMatchesFamily(boardProfileId, state.chipFamily)) {
            return error("board_profile_mismatch");
        }
        if (!state.storageReady) return error("storage_error");
        if (!persistBoardProfile) return error("not_implemented");
        if (!persistBoardProfile(boardProfileId)) return error("storage_error");
        state.boardProfileId = boardProfileId;
        state.boardProfileStored = true;
        res["ok"] = true;
        res["boardProfileId"] = state.boardProfileId;
    } else if (std::string(cmd) == "get_config_hash") {
        res["ok"] = true;
        res["configLoaded"] = state.configLoaded;
        if (state.configLoaded) {
            res["configHash"] = state.configHash;
            res["projectConfigHash"] = projectConfigHash(state.configJson);
        } else {
            res["configHash"] = nullptr;
            res["projectConfigHash"] = nullptr;
        }
    } else if (std::string(cmd) == "get_runtime_state") {
        if (!state.configLoaded) return error("invalid_config");
        res["ok"] = true;
        res["buttonPressed"] = state.stableButtonPressed;
        res["ledOn"] = state.ledOn;
        JsonObject components = res["components"].to<JsonObject>();
        for (const PeripheralState& peripheral : state.peripherals) {
            if (peripheral.type == "button") {
                components[peripheral.id] = peripheral.booleanReading;
            } else if (peripheral.type == "led" || isBuzzerType(peripheral.type)) {
                components[peripheral.id] = peripheral.actuatorOn;
            } else if (peripheral.type == "servo") {
                components[peripheral.id] = peripheral.servoAngle;
            } else if (!peripheral.hasReading) {
                components[peripheral.id] = nullptr;
            } else if (isDhtType(peripheral.type)) {
                JsonObject reading = components[peripheral.id].to<JsonObject>();
                reading["temperatureC"] = peripheral.reading;
                reading["humidityPct"] = peripheral.humidityPct;
            } else {
                components[peripheral.id] = peripheral.reading;
            }
        }
    } else if (std::string(cmd) == "set_config") {
        if (!req["config"].is<JsonObjectConst>()) return error("invalid_config");
        if (!req["config"]["device"]["wifi"].is<JsonObjectConst>()) return error("invalid_config");
        JsonDocument config;
        config.set(req["config"]);
        config["device"]["wifi"]["enabled"] = state.wifiEnabled;
        config["device"]["wifi"]["ssid"] = state.wifiSsid;
        config["device"]["wifi"]["password"] = state.wifiPassword;
        DeviceState candidate = state;
        std::string errorCode;
        if (!buildConfiguration(config.as<JsonVariantConst>(), candidate, errorCode)) {
            return error(errorCode.c_str());
        }
        JsonDocument compactConfig;
        compactConfig.set(config);
        candidate.configJson = serialize(compactConfig);
        if (candidate.configJson.size() > kMaxConfigBytes) return error("invalid_config");
        candidate.configHash = sha256Hex(candidate.configJson);
        candidate.safeMode = true;
        candidate.storageReady = state.storageReady;
        candidate.sensorStreamEnabled = true;
        candidate.nextSensorStreamMs = nowMs;
        if (!persistConfig) return error("not_implemented");
        if (!persistConfig(candidate.configJson)) return error("storage_error");
        state = candidate;
        res["ok"] = true;
        res["configHash"] = state.configHash;
        res["projectConfigHash"] = projectConfigHash(state.configJson);
    } else if (std::string(cmd) == "set_wifi_config") {
        if (!state.storageReady) return error("storage_error");
        if (!req["ssid"].is<const char*>() || !req["password"].is<const char*>() ||
            !req["openNetwork"].is<bool>()) return error("invalid_config");
        const std::string ssid = req["ssid"].as<const char*>();
        std::string password = req["password"].as<const char*>();
        const bool openNetwork = req["openNetwork"].as<bool>();
        if (ssid.empty() || ssid.size() > 32 || password.size() > 64) return error("invalid_config");
        if (openNetwork) {
            if (!password.empty()) return error("invalid_config");
        } else if (password.empty()) {
            if (ssid != state.wifiSsid || state.wifiPassword.empty()) return error("wifi_password_required");
            password = state.wifiPassword;
        } else if (password.size() < 8) {
            return error("invalid_config");
        }

        JsonDocument config;
        if (state.configLoaded) {
            if (deserializeJson(config, state.configJson)) return error("invalid_config");
        } else {
            config["schemaVersion"] = "1.0";
            config["device"]["name"] = "AulaBot";
            config["peripherals"].to<JsonArray>();
            config["automations"].to<JsonArray>();
        }
        config["device"]["wifi"]["enabled"] = true;
        config["device"]["wifi"]["ssid"] = ssid;
        config["device"]["wifi"]["password"] = password;
        const std::string updatedConfig = serialize(config);
        if (updatedConfig.size() > kMaxConfigBytes) return error("invalid_config");
        if (!persistConfig) return error("not_implemented");
        if (!persistConfig(updatedConfig)) return error("storage_error");

        state.configLoaded = true;
        state.configJson = updatedConfig;
        state.configHash = sha256Hex(updatedConfig);
        state.wifiEnabled = true;
        state.wifiSsid = ssid;
        state.wifiPassword = password;
        state.wifiStatus = "connecting";
        state.wifiCurrentSsid.clear();
        state.wifiIp.clear();
        state.wifiError.clear();
        res["ok"] = true;
        res["configHash"] = state.configHash;
        res["projectConfigHash"] = projectConfigHash(state.configJson);
    } else if (std::string(cmd) == "get_wifi_status") {
        res["ok"] = true;
        res["status"] = state.wifiStatus;
        res["enabled"] = state.wifiEnabled;
        res["configuredSsid"] = state.wifiSsid;
        res["hasPassword"] = !state.wifiPassword.empty();
        res["openNetwork"] = state.wifiEnabled && state.wifiPassword.empty();
        if (!state.wifiCurrentSsid.empty()) res["ssid"] = state.wifiCurrentSsid;
        if (!state.wifiIp.empty()) res["ip"] = state.wifiIp;
        if (!state.wifiError.empty()) res["error"] = state.wifiError;
    } else if (std::string(cmd) == "start_wifi_scan") {
        if (state.wifiScanStatus == "scanning") return error("busy");
        state.wifiScanStatus = "scanning";
        state.wifiScanRequested = true;
        state.wifiScanError.clear();
        state.wifiNetworks.clear();
        res["ok"] = true;
        res["status"] = state.wifiScanStatus;
    } else if (std::string(cmd) == "get_wifi_scan_status") {
        res["ok"] = true;
        res["status"] = state.wifiScanStatus;
        res["total"] = state.wifiNetworks.size();
        if (!state.wifiScanError.empty()) res["error"] = state.wifiScanError;
    } else if (std::string(cmd) == "get_wifi_scan_results") {
        if (state.wifiScanStatus != "complete") return error("wifi_scan_not_ready");
        if (!req["offset"].is<unsigned int>() || !req["limit"].is<unsigned int>()) return error("invalid_config");
        const unsigned int offset = req["offset"].as<unsigned int>();
        const unsigned int limit = req["limit"].as<unsigned int>();
        if (limit == 0 || limit > 10 || offset > state.wifiNetworks.size()) return error("invalid_config");
        res["ok"] = true;
        res["offset"] = offset;
        res["total"] = state.wifiNetworks.size();
        JsonArray networks = res["networks"].to<JsonArray>();
        const size_t end = std::min(state.wifiNetworks.size(), static_cast<size_t>(offset + limit));
        for (size_t index = offset; index < end; ++index) {
            const WifiNetwork& network = state.wifiNetworks[index];
            JsonObject item = networks.add<JsonObject>();
            item["ssid"] = network.ssid;
            item["rssi"] = network.rssi;
            item["secured"] = network.secured;
        }
    } else if (std::string(cmd) == "format_storage") {
        if (!req["confirm"].is<bool>() || !req["confirm"].as<bool>()) return error("invalid_config");
        if (state.configLoaded || state.storageReady) return error("format_not_required");
        if (!formatStorage) return error("not_implemented");
        if (!formatStorage()) return error("storage_error");
        state.storageReady = true;
        state.safeMode = true;
        state.boardProfileStored = false;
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
        state.nextSensorStreamMs = nowMs;
        if (state.safeMode) {
            state.ledOn = false;
            for (PeripheralState& peripheral : state.peripherals) {
                peripheral.actuatorOn = false;
                peripheral.servoTestUntilMs = 0;
                peripheral.buzzerUntilMs = 0;
                if (peripheral.type == "servo") peripheral.servoAngle = 90;
            }
        }
        res["ok"] = true;
    } else if (std::string(cmd) == "set_actuator_state") {
        std::string id;
        if (!getId(req, id)) return error("invalid_config");
        if (!state.configLoaded) return error("invalid_config");
        if (!state.safeMode) return error("busy");
        PeripheralState* peripheral = nullptr;
        for (PeripheralState& item : state.peripherals) {
            if (item.id == id) {
                peripheral = &item;
                break;
            }
        }
        if (!peripheral || (peripheral->type != "led" && peripheral->type != "servo")) {
            return error("unknown_id");
        }
        if (peripheral->type == "led") {
            if (!req["value"].is<bool>()) return error("invalid_config");
            peripheral->actuatorOn = req["value"].as<bool>();
            if (id == state.ledId) state.ledOn = peripheral->actuatorOn;
        } else {
            if (!req["value"].is<int>()) return error("invalid_config");
            const int angle = req["value"].as<int>();
            if (angle < 0 || angle > 180) return error("invalid_config");
            peripheral->servoAngle = angle;
            peripheral->servoTestUntilMs = 0;
            peripheral->actuatorOn = true;
        }
        res["ok"] = true;
    } else if (std::string(cmd) == "test_actuator") {
        std::string id;
        if (!getId(req, id)) return error("invalid_config");
        if (!state.configLoaded) return error("invalid_config");
        if (!state.safeMode) return error("busy");
        PeripheralState* peripheral = nullptr;
        for (PeripheralState& item : state.peripherals) {
            if (item.id == id) {
                peripheral = &item;
                break;
            }
        }
        if (!peripheral || !isActuatorType(peripheral->type)) return error("unknown_id");
        if (peripheral->type == "led") {
            if (!req["value"].is<bool>()) return error("invalid_config");
            peripheral->actuatorOn = req["value"].as<bool>();
            if (id == state.ledId) state.ledOn = peripheral->actuatorOn;
        } else if (peripheral->type == "servo") {
            if (!req["value"].is<int>()) return error("invalid_config");
            const int angle = req["value"].as<int>();
            if (angle < 0 || angle > 180) return error("invalid_config");
            peripheral->servoAngle = angle;
            peripheral->servoTestUntilMs = nowMs + 1000;
            peripheral->actuatorOn = true;
        } else {
            if (!req["value"].is<bool>()) return error("invalid_config");
            peripheral->actuatorOn = req["value"].as<bool>();
            peripheral->buzzerUntilMs = peripheral->actuatorOn ? nowMs + 180 : 0;
        }
        res["ok"] = true;
    } else if (std::string(cmd) == "read_sensor") {
        std::string id;
        if (!getId(req, id)) return error("invalid_config");
        if (!state.configLoaded) return error("invalid_config");
        const PeripheralState* peripheral = nullptr;
        for (const PeripheralState& item : state.peripherals) {
            if (item.id == id) {
                peripheral = &item;
                break;
            }
        }
        if (!peripheral || !isSensorType(peripheral->type)) return error("unknown_id");
        res["ok"] = true;
        res["id"] = id;
        if (peripheral->type == "button") {
            res["value"] = peripheral->booleanReading;
        } else if (!peripheral->hasReading) {
            res["value"] = nullptr;
        } else if (isDhtType(peripheral->type)) {
            JsonObject reading = res["value"].to<JsonObject>();
            reading["temperatureC"] = peripheral->reading;
            reading["humidityPct"] = peripheral->humidityPct;
        } else {
            res["value"] = peripheral->reading;
            if (peripheral->type == "ultrasonic") res["unit"] = "cm";
            if (isAnalogType(peripheral->type)) res["unit"] = "raw";
        }
    } else if (std::string(cmd) == "stream_sensors") {
        if (!state.configLoaded || !req["enabled"].is<bool>()) return error("invalid_config");
        const bool enabled = req["enabled"].as<bool>();
        unsigned long periodMs = state.sensorStreamPeriodMs;
        if (enabled && !req["periodMs"].is<unsigned long>()) return error("invalid_config");
        if (enabled) {
            periodMs = req["periodMs"].as<unsigned long>();
            if (periodMs < 250 || periodMs > 5000) return error("invalid_config");
            for (const PeripheralState& peripheral : state.peripherals) {
                if (isDhtType(peripheral.type) && periodMs < 1000) return error("invalid_config");
            }
        }
        state.sensorStreamEnabled = enabled;
        state.sensorStreamPeriodMs = periodMs;
        state.nextSensorStreamMs = nowMs;
        res["ok"] = true;
        res["enabled"] = state.sensorStreamEnabled;
    } else {
        return error("unknown_cmd");
    }
    return serialize(res);
}
