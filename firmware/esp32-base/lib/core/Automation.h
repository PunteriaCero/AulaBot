#pragma once

#include <string>
#include <vector>

struct RtttlNote {
    unsigned int frequencyHz = 0;
    unsigned long durationMs = 0;
};

struct AutomationPredicate {
    enum class Kind {
        StateEquals,
        ReadingCompare,
    };

    Kind kind = Kind::ReadingCompare;
    std::string sourceId;
    std::string sourceField;
    std::string op;
    bool valueIsBoolean = false;
    bool booleanValue = false;
    double numberValue = 0;
};

struct AutomationAction {
    enum class Type {
        SetLed,
        ToggleLed,
        SetServo,
        SetBuzzer,
        PlayMelody,
        Delay,
    };

    Type type = Type::Delay;
    std::string targetId;
    bool state = false;
    int angle = 90;
    unsigned long durationMs = 0;
    std::string rtttl;
};

struct AutomationRule {
    std::string id;
    bool enabled = false;
    AutomationPredicate trigger;
    std::vector<AutomationPredicate> conditions;
    std::vector<AutomationAction> actions;
    unsigned long cooldownMs = 0;

    bool previousPredicate = false;
    bool armed = true;
    bool running = false;
    bool waiting = false;
    unsigned long waitUntilMs = 0;
    unsigned long lastTriggeredMs = 0;
    bool hasTriggered = false;
    size_t actionIndex = 0;
};

bool validateRtttlMelody(const std::string& source, unsigned int& noteCount, unsigned long& durationMs);
bool readRtttlNote(const std::string& source, unsigned int noteIndex, RtttlNote& note);
bool evaluatePredicate(const struct DeviceState& state, const AutomationPredicate& predicate);
void updateAutomationRuntime(struct DeviceState& state, unsigned long nowMs);
