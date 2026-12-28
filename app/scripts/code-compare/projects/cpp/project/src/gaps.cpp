#include "shapes.hpp"

class Drawable {
public:
    virtual ~Drawable() = default;
    virtual int width() const = 0;
};

class Icon : public Drawable {};

int gaps(shapes::Counter &counter) {
    Icon icon;
    counter.reset(2);
    return missing(3, 1.5);
}
