class Widget:
    def used(self):
        return 1
    def helper(self):
        return 2

def dead_fn():
    return Widget().helper()
