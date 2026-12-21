package com.example;

public class Provider implements Api {
    @Override
    public void run() {
        Helper.help();
    }

    public void unusedPublic() {
    }

    private void deadPrivate() {
    }
}
