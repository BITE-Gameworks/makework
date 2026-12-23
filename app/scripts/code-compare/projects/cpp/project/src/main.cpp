#include "shapes.hpp"

int main() {
    shapes::Counter counter(1);
    counter.increment();
    shapes::Square square{4};
    int total = shapes::area(square);
    shapes::Square wrong = total;
    return total + counter.value() + wrong.side;
}
