package util

func Greet(name string) string {
	return "Hello, " + name
}

type Counter struct {
	Value int
}

func NewCounter(value int) *Counter {
	return &Counter{Value: value}
}

func (c *Counter) Increment() int {
	c.Value++
	return c.Value
}
