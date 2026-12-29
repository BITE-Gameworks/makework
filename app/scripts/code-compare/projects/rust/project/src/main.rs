mod gaps;
mod util;

use helper::shout;
use util::{greet, Counter};
use not_here::Missing;

fn main() {
    let mut counter = Counter::new(1);
    counter.increment();
    let text = greet("ada");
    let loud = shout(text);
    let wrong: i32 = "no";
    let _ = (loud, counter.value, wrong);
}
