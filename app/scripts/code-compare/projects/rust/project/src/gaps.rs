use crate::util::Counter;

trait Drawable {
    fn width(&self) -> u32;
}

struct Icon;

impl Drawable for Icon {}

pub fn gaps(counter: &mut Counter) -> i32 {
    counter.reset(2);
    missing(3, 1.5)
}
