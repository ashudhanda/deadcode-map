package com.example;
import org.osgi.service.component.annotations.Activate;
public abstract class Base {
  @Activate protected void start() { Helper.help(); }
}
