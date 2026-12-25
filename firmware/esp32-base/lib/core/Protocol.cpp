#include "Protocol.h"

#include "Hash.h"
#include <ArduinoJson.h>
#include <algorithm>
#include <cmath>
#include <set>

std::string sanitizeWifiSsid(const std::string& raw) {
    std::string result;
    result.reserve(raw.size());
    for (size_t index = 0; index < raw.size() && result.size() < 32;) {
        const unsigned char first = static_cast<unsigned char>(raw[index]);
        if (first < 0x20 || first == 0x7f) {
            ++index;
            continue;
        }
        if (first < 0x80) {
            result.push_back(static_cast<char>(first));
            ++index;
            continue;
        }

        size_t length = 0;
        if (first >= 0xc2 && first <= 0xdf) length = 2;
        else if (first >= 0xe0 && first <= 0xef) length = 3;
        else if (first >= 0xf0 && first <= 0xf4) length = 4;

        if (length == 0 || index + length > raw.size()) {
            result.push_back('?');
            ++index;
            continue;
        }

        bool valid = true;
        for (size_t offset = 1; offset < length; ++offset) {
            const unsigned char continuation = static_cast<unsigned char>(raw[index + offset]);
            if (continuation < 0x80 || continuation > 0xbf) valid = false;
        }
        if (length >= 3) {
            const unsigned char second = static_cast<unsigned char>(raw[index + 1]);
            if (first == 0xe0 && second < 0xa0) valid = false;
            if (first == 0xed && second >= 0xa0) valid = false;
            if (first == 0xf0 && second < 0x90) valid = false;
            if (first == 0xf4 && second >= 0x90) valid = false;
        }
        if (!valid || (length == 3 && raw[index] == static_cast<char>(0xef) &&
                       raw[index + 1] == static_cast<char>(0xbf) &&
                       raw[index + 2] == static_cast<char>(0xbd))) {
            result.push_back('?');
            index += length;
            continue;
        }

        if (result.size() + length > 32) break;
        result.append(raw, index, length);
        index += length;
    }
    return result;
}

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

constexpr unsigned long kWifiScanRetryMs = 1000;
}  // namespace

std::string busyError(const char* scope, unsigned long retryAfterMs) {
    JsonDocument res;
    res["ok"] = false;
    res["error"] = "busy";
    res["scope"] = scope;
    if (retryAfterMs > 0) res["retryAfterMs"] = retryAfterMs;
    return serialize(res);
}

std::string bootEventJson(const DeviceState& state) {
    JsonDocument event;
    event["event"] = "boot";
    event["bootId"] = state.bootId;
    event["resetReason"] = state.resetReason;
    event["fw"] = FW_VERSION;
    event["protocol"] = PROTOCOL_VERSION;
    event["powerProtection"] = state.powerProtection;
    return serialize(event);
}

namespace {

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

bool hasMember(const JsonObjectConst& object, const char* key) {
    for (JsonPairConst pair : object) {
        if (std::string(pair.key().c_str()) == key) return true;
    }
    return false;
}

bool isNumeric(JsonVariantConst value) {
    return value.is<double>() || value.is<int>() || value.is<unsigned int>() ||
           value.is<long>() || value.is<unsigned long>();
}

bool validComparison(const std::string& op) {
    return op == "lt" || op == "lte" || op == "gt" || op == "gte" ||
           op == "eq" || op == "neq";
}

const PeripheralState* findConfiguredPeripheral(const DeviceState& state, const std::string& id) {
    for (const PeripheralState& peripheral : state.peripherals) {
        if (peripheral.id == id) return &peripheral;
    }
    return nullptr;
}

bool readPredicate(
    const JsonVariantConst& value,
    const DeviceState& config,
    bool allowStateEquals,
    AutomationPredicate& predicate
) {
    if (!value.is<JsonObjectConst>()) return false;
    std::string sourceId;
    if (!readString(value["sourceId"], sourceId)) return false;
    const PeripheralState* source = findConfiguredPeripheral(config, sourceId);
    if (!source || !isSensorType(source->type)) return false;
    predicate.sourceId = sourceId;

    const std::string kind = value["kind"] | "";
    if (kind == "state_eq" && allowStateEquals) {
        if (!value["value"].is<bool>() && !isNumeric(value["value"])) return false;
        predicate.kind = AutomationPredicate::Kind::StateEquals;
        predicate.valueIsBoolean = value["value"].is<bool>();
        if (predicate.valueIsBoolean) {
            if (source->type != "button") return false;
            predicate.booleanValue = value["value"].as<bool>();
        } else {
            predicate.numberValue = value["value"].as<double>();
            if (!std::isfinite(predicate.numberValue)) return false;
        }
        predicate.op = "eq";
        return true;
    }

    if (kind != "reading_compare" && !(kind == "reading_changed" && !allowStateEquals)) {
        return false;
    }
    std::string op = value["op"] | "";
    if (!validComparison(op) || (!value["value"].is<bool>() && !isNumeric(value["value"]))) return false;
    predicate.kind = AutomationPredicate::Kind::ReadingCompare;
    predicate.op = op;
    predicate.valueIsBoolean = value["value"].is<bool>();
    if (predicate.valueIsBoolean) {
        if (source->type != "button" || (op != "eq" && op != "neq")) return false;
        predicate.booleanValue = value["value"].as<bool>();
    } else {
        predicate.numberValue = value["value"].as<double>();
        if (!std::isfinite(predicate.numberValue)) return false;
    }

    const JsonObjectConst predicateObject = value.as<JsonObjectConst>();
    const bool hasField = hasMember(predicateObject, "sourceField");
    if (hasField && !value["sourceField"].is<const char*>()) return false;
    const std::string field = hasField ? value["sourceField"].as<const char*>() : "";
    const bool dht = isDhtType(source->type);
    if (dht) {
        if (field != "temperatureC" && field != "humidityPct") return false;
        predicate.sourceField = field;
    } else if (hasField) {
        return false;
    }
    return true;
}

bool parseAutomationAction(
    const JsonVariantConst& value,
    const DeviceState& config,
    AutomationAction& action
) {
    if (!value.is<JsonObjectConst>()) return false;
    const std::string type = value["type"] | "";
    if (type == "delay") {
        if (!value["durationMs"].is<unsigned long>() ||
            value["durationMs"].as<unsigned long>() > 60000) return false;
        action.type = AutomationAction::Type::Delay;
        action.durationMs = value["durationMs"].as<unsigned long>();
        return true;
    }

    std::string targetId;
    if (!readString(value["targetId"], targetId)) return false;
    const PeripheralState* target = findConfiguredPeripheral(config, targetId);
    if (!target || target->type == "i2c_display") return false;
    action.targetId = targetId;

    if (type == "set_led" || type == "toggle_led") {
        if (target->type != "led") return false;
        if (type == "set_led") {
            if (!value["state"].is<bool>()) return false;
            action.type = AutomationAction::Type::SetLed;
            action.state = value["state"].as<bool>();
        } else {
            action.type = AutomationAction::Type::ToggleLed;
        }
        return true;
    }
    if (type == "set_servo") {
        if (target->type != "servo" || !isNumeric(value["angle"])) return false;
        const double angle = value["angle"].as<double>();
        if (!std::isfinite(angle) || angle < 0 || angle > 180) return false;
        action.type = AutomationAction::Type::SetServo;
        action.angle = static_cast<int>(std::floor(angle + 0.5));
        return true;
    }
    if (type == "set_buzzer") {
        if (!isBuzzerType(target->type) || !value["state"].is<bool>()) return false;
        action.type = AutomationAction::Type::SetBuzzer;
        action.state = value["state"].as<bool>();
        const JsonObjectConst actionObject = value.as<JsonObjectConst>();
        if (hasMember(actionObject, "durationMs")) {
            if (!value["durationMs"].is<unsigned long>()) return false;
            const unsigned long duration = value["durationMs"].as<unsigned long>();
            if (duration < 50 || duration > 5000) return false;
            action.durationMs = duration;
        } else if (action.state) {
            action.durationMs = 1000;
        }
        return true;
    }
    if (type == "play_melody") {
        if (target->type != "passive_buzzer" || !value["rtttl"].is<const char*>()) return false;
        action.rtttl = value["rtttl"].as<const char*>();
        unsigned int noteCount = 0;
        unsigned long durationMs = 0;
        if (!validateRtttlMelody(action.rtttl, noteCount, durationMs)) return false;
        action.type = AutomationAction::Type::PlayMelody;
        action.durationMs = durationMs;
        return true;
    }
    return false;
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
    next.storageReady = candidate.storageReady;
    next.resetReason = candidate.resetReason;
    next.powerProtection = candidate.powerProtection;
    next.bootId = candidate.bootId;
    next.pairingCode = candidate.pairingCode;
    next.sensorStreamEnabled = candidate.sensorStreamEnabled;
    next.sensorStreamPeriodMs = candidate.sensorStreamPeriodMs;
    next.nextSensorStreamMs = candidate.nextSensorStreamMs;
    next.nextSensorSampleMs = candidate.nextSensorSampleMs;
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
    std::set<std::string> automationIds;
    for (JsonVariantConst item : automations) {
        if (!item.is<JsonObjectConst>()) {
            errorCode = "invalid_config";
            return false;
        }
        std::string id;
        if (!readString(item["id"], id) || !validId(id) || !automationIds.insert(id).second ||
            !item["name"].is<const char*>() ||
            std::string(item["name"].as<const char*>()).empty() ||
            std::string(item["name"].as<const char*>()).size() > 60 ||
            !item["enabled"].is<bool>()) {
            errorCode = "invalid_config";
            return false;
        }
        const std::string authoringMode = item["authoringMode"] | "";
        if (authoringMode != "form" && authoringMode != "blocks" && authoringMode != "code") {
            errorCode = "invalid_config";
            return false;
        }
        AutomationRule rule;
        rule.id = id;
        rule.enabled = item["enabled"].as<bool>();
        const JsonObjectConst automationObject = item.as<JsonObjectConst>();
        if (hasMember(automationObject, "cooldownMs")) {
            if (!isNumeric(item["cooldownMs"])) {
                errorCode = "invalid_config";
                return false;
            }
            const double cooldown = item["cooldownMs"].as<double>();
            if (!std::isfinite(cooldown) || cooldown < 0 ||
                cooldown > 4294967295.0 || std::floor(cooldown) != cooldown) {
                errorCode = "invalid_config";
                return false;
            }
            rule.cooldownMs = static_cast<unsigned long>(cooldown);
        }
        const JsonVariantConst trigger = item["trigger"];
        if (!trigger.is<JsonObjectConst>() || std::string(trigger["kind"] | "") != "reading_changed" ||
            !readPredicate(trigger, next, false, rule.trigger)) {
            errorCode = "invalid_config";
            return false;
        }

        if (hasMember(automationObject, "conditions")) {
            const JsonArrayConst conditions = item["conditions"].as<JsonArrayConst>();
            if (!conditions) {
                errorCode = "invalid_config";
                return false;
            }
            for (JsonVariantConst conditionValue : conditions) {
                AutomationPredicate condition;
                if (!readPredicate(conditionValue, next, true, condition)) {
                    errorCode = "invalid_config";
                    return false;
                }
                rule.conditions.push_back(condition);
            }
        }

        const JsonArrayConst actions = item["actions"].as<JsonArrayConst>();
        if (!actions || actions.size() == 0) {
            errorCode = "invalid_config";
            return false;
        }
        for (JsonVariantConst actionValue : actions) {
            AutomationAction action;
            if (!parseAutomationAction(actionValue, next, action)) {
                errorCode = "invalid_config";
                return false;
            }
            rule.actions.push_back(action);
        }
        next.automationEnabled = next.automationEnabled || rule.enabled;
        next.automationRules.push_back(rule);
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

void applyBootPowerProtection(DeviceState& state) {
    if (state.resetReason != "brownout") return;
    state.powerProtection = true;
    state.safeMode = true;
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
    const JsonDocument& req,
    DeviceState& state,
    unsigned long nowMs,
    PersistConfig persistConfig,
    FormatStorage formatStorage,
    PersistBoardProfile persistBoardProfile
) {
    const char* cmd = req["cmd"] | "";
    JsonDocument res;

    if (std::string(cmd) == "ping") {
        res["ok"] = true;
        res["pong"] = true;
    } else if (std::string(cmd) == "get_status") {
        res["ok"] = true;
        res["fw"] = FW_VERSION;
        res["protocol"] = PROTOCOL_VERSION;
        res["bootId"] = state.bootId;
        res["schemaVersion"] = "1.0";
        res["chipFamily"] = state.chipFamily;
        res["boardProfileId"] = state.boardProfileId;
        res["boardProfileStored"] = state.boardProfileStored;
        res["configLoaded"] = state.configLoaded;
        res["storageReady"] = state.storageReady;
        res["safeMode"] = state.safeMode;
        res["resetReason"] = state.resetReason;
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
    } else if (std::string(cmd) == "get_pairing_code") {
        if (state.pairingCode.empty()) return error("not_configured");
        res["ok"] = true;
        res["pairingCode"] = state.pairingCode;
    } else if (std::string(cmd) == "start_wifi_scan") {
        if (state.wifiScanStatus == "scanning") return busyError("wifi_scan", kWifiScanRetryMs);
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
                peripheral.melodyRtttl.clear();
                peripheral.melodyNextNoteMs = 0;
                peripheral.buzzerFrequencyHz = 0;
                ++peripheral.outputGeneration;
                peripheral.buzzerEffectGeneration = peripheral.outputGeneration;
                if (peripheral.type == "servo") peripheral.servoAngle = 90;
            }
        }
        res["ok"] = true;
    } else if (std::string(cmd) == "set_actuator_state") {
        std::string id;
        if (!getId(req, id)) return error("invalid_config");
        if (!state.configLoaded) return error("invalid_config");
        if (!state.safeMode) return busyError("automation");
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
        if (!state.safeMode) return busyError("automation");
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
            peripheral->melodyRtttl.clear();
            peripheral->melodyNextNoteMs = 0;
            peripheral->buzzerFrequencyHz = req["value"].as<bool>() ? 2000 : 0;
            ++peripheral->outputGeneration;
            peripheral->buzzerEffectGeneration = peripheral->outputGeneration;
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
    // Una orden que activa actuadores es la confirmación explícita para salir de la protección.
    const std::string command(cmd);
    if (state.powerProtection &&
        (command == "set_actuator_state" || command == "test_actuator" ||
         (command == "safe_mode" && !state.safeMode))) {
        state.powerProtection = false;
    }
    if (std::string(cmd) == "get_status") res["powerProtection"] = state.powerProtection;
    return serialize(res);
}

std::string handleCommand(
    const std::string& line,
    DeviceState& state,
    unsigned long nowMs,
    PersistConfig persistConfig,
    FormatStorage formatStorage,
    PersistBoardProfile persistBoardProfile
) {
    JsonDocument request;
    if (deserializeJson(request, line)) return error("bad_json");
    return handleCommand(request, state, nowMs, persistConfig, formatStorage, persistBoardProfile);
}

bool isReadOnlyCommand(const std::string& command) {
    return command == "ping" || command == "get_status" || command == "get_wifi_status" ||
        command == "get_wifi_scan_status" || command == "get_wifi_scan_results" ||
        command == "get_config_hash" || command == "get_config" ||
        command == "get_runtime_state" || command == "read_sensor" ||
        command == "get_pairing_code";
}

std::string dispatchProtocolCommand(
    const JsonDocument& request,
    DeviceState& state,
    ControlLease& controlLease,
    const std::string& owner,
    bool fromWifi,
    unsigned long nowMs,
    PersistConfig persistConfig,
    FormatStorage formatStorage,
    PersistBoardProfile persistBoardProfile,
    EnsurePairingCode ensurePairingCode
) {
    const std::string command = request["cmd"] | "";
    if (fromWifi && (command == "set_wifi_config" || command == "get_pairing_code")) {
        return error("serial_only");
    }

    if (command == "claim_control") {
        const bool force = request["force"] == true;
        if (fromWifi && force) return error("not_allowed");
        if (!controlLease.acquire(owner, nowMs, force)) {
            return busyError("control", controlLease.remainingMs(nowMs));
        }
        return "{\"ok\":true,\"leaseMs\":30000}";
    }
    if (command == "heartbeat") {
        if (!controlLease.renew(owner, nowMs)) return error("control_lease_expired");
        return "{\"ok\":true}";
    }
    if (command == "release_control") {
        const std::string currentOwner = controlLease.activeOwner(nowMs);
        if (!currentOwner.empty() && currentOwner != owner) {
            return busyError("control", controlLease.remainingMs(nowMs));
        }
        controlLease.release(owner);
        return "{\"ok\":true}";
    }
    if (command == "get_pairing_code" &&
        (!ensurePairingCode || !ensurePairingCode(state.pairingCode))) {
        return error("storage_error");
    }

    const std::string activeOwner = controlLease.activeOwner(nowMs);
    if (!isReadOnlyCommand(command) && activeOwner != owner) {
        if (!activeOwner.empty()) return busyError("control", controlLease.remainingMs(nowMs));
        if (fromWifi) return error("control_required");
        if (!controlLease.acquire(owner, nowMs)) {
            return busyError("control", controlLease.remainingMs(nowMs));
        }
    } else if (activeOwner == owner) {
        controlLease.renew(owner, nowMs);
    }

    if (command == "set_wifi_config" &&
        (!ensurePairingCode || !ensurePairingCode(state.pairingCode))) {
        return error("storage_error");
    }

    return handleCommand(request, state, nowMs, persistConfig, formatStorage, persistBoardProfile);
}
