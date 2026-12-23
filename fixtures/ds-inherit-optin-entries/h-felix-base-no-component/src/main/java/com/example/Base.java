package com.example;
import org.apache.felix.scr.annotations.Reference;
public abstract class Base {
  @Reference protected Api api;
  protected void bindApi(Api a) { Helper.help(); }
  protected void unbindApi(Api a) { Helper.help(); }
}
