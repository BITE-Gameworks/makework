#ifndef UTIL_H
#define UTIL_H

struct counter {
    int value;
};

struct counter counter_new(int value);
int counter_increment(struct counter *c);
int add(int a, int b);

#endif
