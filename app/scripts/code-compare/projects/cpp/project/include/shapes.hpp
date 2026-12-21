#pragma once

namespace shapes {

class Counter {
public:
    explicit Counter(int value) : value_(value) {}
    int increment();
    int value() const { return value_; }

private:
    int value_;
};

struct Square {
    int side;
};

int area(const Square &square);

}
