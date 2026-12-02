import json

def outer():
    def json():
        return 1
    return 2

print(outer())
