package com.example;
import org.osgi.service.component.annotations.Reference;
public abstract class Base {
  @Reference protected Api api;
}
