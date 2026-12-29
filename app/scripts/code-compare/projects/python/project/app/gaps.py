from abc import ABC, abstractmethod


class Drawable(ABC):
    @abstractmethod
    def width(self) -> int: ...


class Icon(Drawable):
    def draw(self):
        self.reset(2)


def gaps():
    icon = Icon()
    return missing(3, icon)
