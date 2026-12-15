#include "Automation.h"
#include "Protocol.h"

#include <cmath>

namespace {
constexpr size_t kMaxRtttlChars = 512;
constexpr unsigned int kMaxRtttlNotes = 64;
constexpr unsigned long kMaxRtttlDurationMs = 10000;

bool reached(unsigned long nowMs, unsigned long deadlineMs) {
    return static_cast<long>(nowMs - deadlineMs) >= 0;
}

char lowerAscii(char value) {
    return value >= 'A' && value <= 'Z' ? static_cast<char>(value - 'A' + 'a') : value;
}

bool isSpace(char value) {
    return value == ' ' || value == '\t' || value == '\r' || value == '\n';
}

std::string trim(const std::string& value) {
    size_t first = 0;
    while (first < value.size() && isSpace(value[first])) ++first;
    size_t last = value.size();
    while (last > first && isSpace(value[last - 1])) --last;
    return value.substr(first, last - first);
}

bool fitsRtttlCharacterLimit(const std::string& value) {
    if (value.size() > 2048) return false;
    size_t units = 0;
    for (size_t index = 0; index < value.size();) {
        const unsigned char lead = static_cast<unsigned char>(value[index]);
        unsigned int codePoint = 0;
        size_t bytes = 0;
        if (lead <= 0x7f) {
            codePoint = lead;
            bytes = 1;
        } else if (lead >= 0xc2 && lead <= 0xdf) {
            codePoint = lead & 0x1f;
            bytes = 2;
        } else if (lead >= 0xe0 && lead <= 0xef) {
            codePoint = lead & 0x0f;
            bytes = 3;
        } else if (lead >= 0xf0 && lead <= 0xf4) {
            codePoint = lead & 0x07;
            bytes = 4;
        } else {
            return false;
        }
        if (index + bytes > value.size()) return false;
        for (size_t offset = 1; offset < bytes; ++offset) {
            const unsigned char continuation = static_cast<unsigned char>(value[index + offset]);
            if ((continuation & 0xc0) != 0x80) return false;
            codePoint = (codePoint << 6) | (continuation & 0x3f);
        }
        if ((bytes == 3 && codePoint < 0x800) ||
            (bytes == 4 && codePoint < 0x10000) ||
            (codePoint >= 0xd800 && codePoint <= 0xdfff) ||
            codePoint > 0x10ffff) return false;
        units += codePoint > 0xffff ? 2 : 1;
        if (units > kMaxRtttlChars) return false;
        index += bytes;
    }
    return true;
}

bool parseUnsigned(const std::string& value, unsigned int& result) {
    if (value.empty()) return false;
    unsigned long parsed = 0;
    for (char character : value) {
        if (character < '0' || character > '9') return false;
        const unsigned int digit = static_cast<unsigned int>(character - '0');
        if (parsed > (10000UL - digit) / 10UL) return false;
        parsed = parsed * 10 + digit;
    }
    result = static_cast<unsigned int>(parsed);
    return true;
}

bool isDurationDenominator(unsigned int value) {
    return value == 1 || value == 2 || value == 4 ||
           value == 8 || value == 16 || value == 32;
}

bool parseMelody(
    const std::string& source,
    bool readTarget,
    unsigned int targetIndex,
    RtttlNote& targetNote,
    unsigned int& noteCount,
    unsigned long& totalDuration
) {
    noteCount = 0;
    totalDuration = 0;
    if (source.empty() || !fitsRtttlCharacterLimit(source)) return false;

    const size_t firstColon = source.find(':');
    if (firstColon == std::string::npos) return false;
    const size_t secondColon = source.find(':', firstColon + 1);
    if (secondColon == std::string::npos ||
        source.find(':', secondColon + 1) != std::string::npos ||
        trim(source.substr(0, firstColon)).empty()) return false;

    unsigned int defaultDuration = 4;
    unsigned int defaultOctave = 5;
    unsigned int beatsPerMinute = 100;
    bool seenDuration = false;
    bool seenOctave = false;
    bool seenBpm = false;
    const std::string header = trim(source.substr(firstColon + 1, secondColon - firstColon - 1));
    if (!header.empty()) {
        size_t start = 0;
        while (start <= header.size()) {
            const size_t comma = header.find(',', start);
            const size_t end = comma == std::string::npos ? header.size() : comma;
            const std::string setting = trim(header.substr(start, end - start));
            const size_t equals = setting.find('=');
            if (equals == std::string::npos || setting.size() <= equals + 1) return false;
            for (size_t index = 1; index < equals; ++index) {
                if (!isSpace(setting[index])) return false;
            }
            const char key = lowerAscii(setting[0]);
            unsigned int value = 0;
            if (!parseUnsigned(trim(setting.substr(equals + 1)), value)) return false;
            if (key == 'd') {
                if (seenDuration || !isDurationDenominator(value)) return false;
                seenDuration = true;
                defaultDuration = value;
            } else if (key == 'o') {
                if (seenOctave || value < 3 || value > 7) return false;
                seenOctave = true;
                defaultOctave = value;
            } else if (key == 'b') {
                if (seenBpm || value < 1 || value > 1000) return false;
                seenBpm = true;
                beatsPerMinute = value;
            } else {
                return false;
            }
            if (comma == std::string::npos) break;
            start = comma + 1;
            if (start == header.size()) return false;
        }
    }

    const std::string list = source.substr(secondColon + 1);
    if (trim(list).empty()) return false;
    static const char noteNames[] = "cdefgab";
    static const int semitones[] = {0, 2, 4, 5, 7, 9, 11};
    size_t start = 0;
    while (start <= list.size()) {
        const size_t comma = list.find(',', start);
        const size_t end = comma == std::string::npos ? list.size() : comma;
        const std::string token = trim(list.substr(start, end - start));
        if (token.empty() || noteCount >= kMaxRtttlNotes) return false;

        size_t position = 0;
        while (position < token.size() && token[position] >= '0' && token[position] <= '9') ++position;
        unsigned int denominator = defaultDuration;
        if (position > 0 && !parseUnsigned(token.substr(0, position), denominator)) return false;
        if (!isDurationDenominator(denominator) || position >= token.size()) return false;

        const char name = lowerAscii(token[position++]);
        int noteSemitone = -1;
        for (size_t index = 0; index < sizeof(noteNames) - 1; ++index) {
            if (noteNames[index] == name) {
                noteSemitone = semitones[index];
                break;
            }
        }
        const bool pause = name == 'p';
        if (!pause && noteSemitone < 0) return false;
        bool sharp = false;
        bool dotted = false;
        if (position < token.size() && token[position] == '#') {
            sharp = true;
            ++position;
        }
        if (position < token.size() && token[position] == '.') {
            dotted = true;
            ++position;
        }
        const size_t octaveStart = position;
        while (position < token.size() && token[position] >= '0' && token[position] <= '9') ++position;
        unsigned int octave = defaultOctave;
        if (position > octaveStart && !parseUnsigned(token.substr(octaveStart, position - octaveStart), octave)) {
            return false;
        }
        if (position != token.size() ||
            (pause && (sharp || position > octaveStart)) ||
            (!pause && (octave < 3 || octave > 7))) return false;

        double duration = 240000.0 / static_cast<double>(beatsPerMinute) /
            static_cast<double>(denominator);
        if (dotted) duration *= 1.5;
        const unsigned long durationMs = static_cast<unsigned long>(std::floor(duration + 0.5));
        if (durationMs < 20) return false;
        totalDuration += durationMs;
        if (totalDuration > kMaxRtttlDurationMs) return false;

        if (readTarget && noteCount == targetIndex) {
            targetNote.durationMs = durationMs;
            targetNote.frequencyHz = pause ? 0 : static_cast<unsigned int>(std::floor(
                440.0 * std::pow(2.0,
                    (12.0 * (static_cast<double>(octave) + 1.0) +
                     noteSemitone + (sharp ? 1.0 : 0.0) - 69.0) / 12.0) + 0.5));
        }
        ++noteCount;
        if (comma == std::string::npos) break;
        start = comma + 1;
        if (start == list.size()) return false;
    }
    return noteCount > 0;
}

const PeripheralState* findPeripheral(const DeviceState& state, const std::string& id) {
    for (const PeripheralState& peripheral : state.peripherals) {
        if (peripheral.id == id) return &peripheral;
    }
    return nullptr;
}

PeripheralState* findPeripheral(DeviceState& state, const std::string& id) {
    for (PeripheralState& peripheral : state.peripherals) {
        if (peripheral.id == id) return &peripheral;
    }
    return nullptr;
}

bool getReading(
    const DeviceState& state,
    const AutomationPredicate& predicate,
    bool& isBoolean,
    bool& booleanValue,
    double& numberValue
) {
    const PeripheralState* source = findPeripheral(state, predicate.sourceId);
    if (!source) return false;
    if (source->type == "button") {
        if (!source->hasReading) return false;
        isBoolean = true;
        booleanValue = source->booleanReading;
        return true;
    }
    if (!source->hasReading) return false;
    isBoolean = false;
    if (source->type == "dht" || source->type == "dht11") {
        if (predicate.sourceField == "temperatureC") numberValue = source->reading;
        else if (predicate.sourceField == "humidityPct") numberValue = source->humidityPct;
        else return false;
    } else {
        if (!predicate.sourceField.empty()) return false;
        numberValue = source->reading;
    }
    return std::isfinite(numberValue);
}

bool compareValues(
    bool isBoolean,
    bool booleanValue,
    double numberValue,
    const AutomationPredicate& predicate
) {
    if (isBoolean != predicate.valueIsBoolean) return false;
    if (isBoolean) {
        if (predicate.op == "eq") return booleanValue == predicate.booleanValue;
        if (predicate.op == "neq") return booleanValue != predicate.booleanValue;
        return false;
    }
    if (predicate.op == "lt") return numberValue < predicate.numberValue;
    if (predicate.op == "lte") return numberValue <= predicate.numberValue;
    if (predicate.op == "gt") return numberValue > predicate.numberValue;
    if (predicate.op == "gte") return numberValue >= predicate.numberValue;
    if (predicate.op == "eq") return numberValue == predicate.numberValue;
    if (predicate.op == "neq") return numberValue != predicate.numberValue;
    return false;
}

void updateLedState(DeviceState& state, PeripheralState& peripheral, bool enabled) {
    peripheral.actuatorOn = enabled;
    if (peripheral.id == state.ledId) state.ledOn = enabled;
}

void clearBuzzerEffect(PeripheralState& peripheral) {
    ++peripheral.outputGeneration;
    peripheral.buzzerEffectGeneration = peripheral.outputGeneration;
    peripheral.buzzerUntilMs = 0;
    peripheral.melodyNextNoteMs = 0;
    peripheral.melodyNoteIndex = 0;
    peripheral.melodyRtttl.clear();
    peripheral.buzzerFrequencyHz = 0;
    peripheral.actuatorOn = false;
}

void playMelody(PeripheralState& peripheral, const AutomationAction& action, unsigned long nowMs) {
    clearBuzzerEffect(peripheral);
    peripheral.melodyRtttl = action.rtttl;
    RtttlNote note;
    if (!readRtttlNote(peripheral.melodyRtttl, 0, note)) return;
    peripheral.melodyNoteIndex = 0;
    peripheral.buzzerFrequencyHz = note.frequencyHz;
    peripheral.actuatorOn = note.frequencyHz != 0;
    peripheral.melodyNextNoteMs = nowMs + note.durationMs;
    peripheral.buzzerEffectGeneration = peripheral.outputGeneration;
}

void executeAction(DeviceState& state, const AutomationAction& action, unsigned long nowMs) {
    if (action.type == AutomationAction::Type::Delay) return;
    PeripheralState* target = findPeripheral(state, action.targetId);
    if (!target) return;
    switch (action.type) {
    case AutomationAction::Type::SetLed:
        updateLedState(state, *target, action.state);
        break;
    case AutomationAction::Type::ToggleLed:
        updateLedState(state, *target, !target->actuatorOn);
        break;
    case AutomationAction::Type::SetServo:
        target->servoAngle = action.angle;
        target->servoTestUntilMs = 0;
        target->actuatorOn = true;
        break;
    case AutomationAction::Type::SetBuzzer:
        clearBuzzerEffect(*target);
        target->actuatorOn = action.state;
        target->buzzerFrequencyHz = action.state ? 2000 : 0;
        if (action.state) {
            target->buzzerUntilMs = nowMs + action.durationMs;
            target->buzzerEffectGeneration = target->outputGeneration;
        }
        break;
    case AutomationAction::Type::PlayMelody:
        playMelody(*target, action, nowMs);
        break;
    case AutomationAction::Type::Delay:
        break;
    }
}

unsigned long actionWaitDuration(const AutomationAction& action) {
    if (action.type == AutomationAction::Type::Delay) return action.durationMs;
    if (action.type == AutomationAction::Type::PlayMelody) return action.durationMs;
    if (action.type == AutomationAction::Type::SetBuzzer && action.state) return action.durationMs;
    return 0;
}

void updateMelodies(DeviceState& state, unsigned long nowMs) {
    for (PeripheralState& peripheral : state.peripherals) {
        if (peripheral.melodyRtttl.empty() || peripheral.buzzerEffectGeneration != peripheral.outputGeneration ||
            !reached(nowMs, peripheral.melodyNextNoteMs)) continue;
        RtttlNote note;
        const unsigned int nextIndex = peripheral.melodyNoteIndex + 1;
        if (!readRtttlNote(peripheral.melodyRtttl, nextIndex, note)) {
            peripheral.melodyRtttl.clear();
            peripheral.melodyNextNoteMs = 0;
            peripheral.buzzerFrequencyHz = 0;
            peripheral.actuatorOn = false;
            continue;
        }
        peripheral.melodyNoteIndex = nextIndex;
        peripheral.buzzerFrequencyHz = note.frequencyHz;
        peripheral.actuatorOn = note.frequencyHz != 0;
        peripheral.melodyNextNoteMs += note.durationMs;
    }

    for (PeripheralState& peripheral : state.peripherals) {
        if (peripheral.buzzerUntilMs == 0 || peripheral.buzzerEffectGeneration != peripheral.outputGeneration ||
            !reached(nowMs, peripheral.buzzerUntilMs)) continue;
        peripheral.buzzerUntilMs = 0;
        peripheral.actuatorOn = false;
        peripheral.buzzerFrequencyHz = 0;
    }
}

void advanceRule(AutomationRule& rule, DeviceState& state, unsigned long nowMs) {
    while (rule.actionIndex < rule.actions.size()) {
        const AutomationAction& action = rule.actions[rule.actionIndex++];
        const unsigned long waitMs = actionWaitDuration(action);
        if (action.type != AutomationAction::Type::Delay) executeAction(state, action, nowMs);
        if (waitMs > 0) {
            rule.waiting = true;
            rule.waitUntilMs = nowMs + waitMs;
            return;
        }
    }
    rule.running = false;
    rule.waiting = false;
    rule.actionIndex = 0;
}
}

bool validateRtttlMelody(const std::string& source, unsigned int& noteCount, unsigned long& durationMs) {
    RtttlNote ignored;
    return parseMelody(source, false, 0, ignored, noteCount, durationMs);
}

bool readRtttlNote(const std::string& source, unsigned int noteIndex, RtttlNote& note) {
    unsigned int noteCount = 0;
    unsigned long durationMs = 0;
    return parseMelody(source, true, noteIndex, note, noteCount, durationMs) && noteIndex < noteCount;
}

bool evaluatePredicate(const DeviceState& state, const AutomationPredicate& predicate) {
    bool isBoolean = false;
    bool booleanValue = false;
    double numberValue = 0;
    if (!getReading(state, predicate, isBoolean, booleanValue, numberValue)) return false;
    return compareValues(isBoolean, booleanValue, numberValue, predicate);
}

void updateAutomationRuntime(DeviceState& state, unsigned long nowMs) {
    if (!state.safeMode) updateMelodies(state, nowMs);
    for (AutomationRule& rule : state.automationRules) {
        bool predicate = rule.enabled && evaluatePredicate(state, rule.trigger);
        if (predicate) {
            for (const AutomationPredicate& condition : rule.conditions) {
                if (!evaluatePredicate(state, condition)) {
                    predicate = false;
                    break;
                }
            }
        }

        if (state.safeMode) {
            rule.running = false;
            rule.waiting = false;
            rule.actionIndex = 0;
            rule.previousPredicate = predicate;
            rule.armed = !predicate;
            continue;
        }

        if (!predicate) rule.armed = true;
        const bool cooldownElapsed = !rule.hasTriggered ||
            static_cast<unsigned long>(nowMs - rule.lastTriggeredMs) >= rule.cooldownMs;
        if (predicate && !rule.previousPredicate && rule.armed && !rule.running &&
            cooldownElapsed) {
            rule.armed = false;
            rule.running = true;
            rule.waiting = false;
            rule.actionIndex = 0;
            rule.hasTriggered = true;
            rule.lastTriggeredMs = nowMs;
        }
        rule.previousPredicate = predicate;

        if (!rule.running) continue;
        if (rule.waiting) {
            if (!reached(nowMs, rule.waitUntilMs)) continue;
            rule.waiting = false;
        }
        advanceRule(rule, state, nowMs);
    }
}
