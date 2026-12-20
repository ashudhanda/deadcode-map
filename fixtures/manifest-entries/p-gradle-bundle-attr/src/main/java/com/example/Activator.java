package com.example;

import org.osgi.framework.BundleActivator;
import org.osgi.framework.BundleContext;

public class Activator implements BundleActivator {
    @Override
    public void start(BundleContext context) {
        Helper.help();
    }

    @Override
    public void stop(BundleContext context) {
    }

    private void deadPrivate() {
    }
}
