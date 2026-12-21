package app;

import app.util.Counter;
import app.util.Util;
import not.here.Missing;

public class Main {
    public static void main(String[] args) {
        Counter counter = new Counter(1);
        counter.increment();
        String text = Util.greet("ada");
        int wrong = "no";
        System.out.println(text + counter.value + wrong);
    }
}
