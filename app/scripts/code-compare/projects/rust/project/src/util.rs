pub fn greet(name: &'static str) -> &'static str {
    name
}

pub struct Counter {
    pub value: i32,
}

impl Counter {
    pub fn new(value: i32) -> Self {
        Counter { value }
    }

    pub fn increment(&mut self) -> i32 {
        self.value += 1;
        self.value
    }
}
