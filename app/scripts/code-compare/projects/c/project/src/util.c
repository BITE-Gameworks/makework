#include "util.h"

struct counter counter_new(int value) {
    struct counter c = { value };
    return c;
}

int counter_increment(struct counter *c) {
    c->value += 1;
    return c->value;
}

int add(int a, int b) {
    return a + b;
}
