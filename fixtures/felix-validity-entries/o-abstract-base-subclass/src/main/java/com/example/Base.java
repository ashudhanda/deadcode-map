package com.example;
import org.apache.felix.scr.annotations.Component;
import org.apache.felix.scr.annotations.Reference;
@Component(componentAbstract = true)
public class Base {
  @Reference protected Api api;
  protected void bindApi(Api a) { Helper.help(); }
  protected void unbindApi(Api a) { Helper.help(); }
}
