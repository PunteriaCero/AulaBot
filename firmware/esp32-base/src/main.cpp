#include <Arduino.h>
#include <LittleFS.h>
#include "Protocol.h"

static DeviceState state;
static String rx;

void setup() {
    Serial.begin(115200);
    state.configLoaded = LittleFS.begin(true) && LittleFS.exists("/config.json");
    Serial.println("{\"event\":\"boot\"}");
}

void loop() {
    while (Serial.available()) {
        char c = (char)Serial.read();
        if (c == '\n') {
            rx.trim();
            if (rx.length()) {
                std::string reply = handleCommand(rx.c_str(), state, millis());
                Serial.println(reply.c_str());
            }
            rx = "";
        } else if (rx.length() < 4096) {
            rx += c;
        }
    }
}
