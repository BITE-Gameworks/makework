package main

import (
	"fmt"

	"example.com/app/util"
	"example.com/helper"
	"example.com/nothere"
)

func main() {
	counter := util.NewCounter(1)
	counter.Increment()
	text := helper.Shout(util.Greet("ada"))
	var wrong int = "no"
	fmt.Println(text, counter.Value, wrong, nothere.X)
}
