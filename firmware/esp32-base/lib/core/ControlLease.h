#pragma once

#include <string>

class ControlLease {
public:
    static constexpr unsigned long kDurationMs = 30000;

    bool acquire(const std::string& owner, unsigned long nowMs, bool force = false);
    bool renew(const std::string& owner, unsigned long nowMs);
    bool owns(const std::string& owner, unsigned long nowMs);
    void release(const std::string& owner);
    std::string activeOwner(unsigned long nowMs);
    /** Milisegundos hasta que vence la concesión vigente (0 si no hay dueño). */
    unsigned long remainingMs(unsigned long nowMs);

private:
    std::string owner_;
    unsigned long expiresAtMs_ = 0;
};
