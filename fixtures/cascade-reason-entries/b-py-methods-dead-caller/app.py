class Widget:
    def used(self):
        return 1
    def dead_caller(self):
        return self._helper() + self.public_helper()
    def _helper(self):
        return 2
    def public_helper(self):
        return 3
    def never_called(self):
        return 4

print(Widget().used())
