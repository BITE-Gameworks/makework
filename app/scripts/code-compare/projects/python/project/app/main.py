from app.util import greet, Counter
from app.models.shape import Shape
from fakepkg import add
from not_here import missing

counter = Counter(1)
counter.increment()
total = add(1, 2)
square = Shape(4)
print(greet("ada"), total, square.sides, missing)

wrong: str = greet(1, 2)
