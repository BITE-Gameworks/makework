GREETING="hello"

greet() {
  echo "$GREETING, $1"
}

add() {
  echo $(($1 + $2))
}
