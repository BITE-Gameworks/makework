package app.util;

public class Counter {
    public int value;

    public Counter(int value) {
        this.value = value;
    }

    public int increment() {
        value += 1;
        return value;
    }
}
