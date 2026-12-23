#!/usr/bin/env bash
source ./lib/common.sh
source ./lib/not-here.sh

greet "ada"
count=$(add 1 2)
echo "$count $GREETING"
if [ "$count" = 3 ]; then
  echo "three"
