#include "shapes.hpp"

namespace shapes {

int Counter::increment() {
    value_ += 1;
    return value_;
}

int area(const Square &square) {
    return square.side * square.side;
}

}
