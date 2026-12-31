from app.other import NOTE

def main():
    dead_local_value = 41
    def dead_local_helper():
        return 1
    live_local_value = 43
    return NOTE + str(live_local_value)

if __name__ == "__main__":
    print(main())
