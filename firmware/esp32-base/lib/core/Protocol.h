#pragma once
#include <string>

// Lógica pura (sin hardware, sin Arduino.h) del protocolo línea-JSON,
// para poder testearla en el PC. Ver docs/protocol-and-schema.md.
struct DeviceState {
    bool configLoaded = false;
    bool safeMode = false;
};

// Procesa una línea de comando y devuelve la línea de respuesta (sin '\n').
std::string handleCommand(const std::string& line, const DeviceState& state, unsigned long nowMs);
