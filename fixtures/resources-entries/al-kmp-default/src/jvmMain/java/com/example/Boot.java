package com.example;

import javafx.application.Application;
import javafx.stage.Stage;

public class Boot extends Application {
    @Override
    public void start(Stage stage) {
        Helper.help();
    }

    public void unusedPublic() {
    }

    private void deadPrivate() {
    }
}
