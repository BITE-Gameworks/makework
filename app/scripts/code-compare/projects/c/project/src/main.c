#include "util.h"

int main(void) {
    struct counter c = counter_new(1);
    counter_increment(&c);
    int total = add(1, 2);
    struct counter wrong = total;
    return total + c.value + wrong.value;
}
