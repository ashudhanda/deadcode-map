package com.example;
import org.osgi.service.component.annotations.Reference;
public public abstract class Base {
  @Reference protected void bindApi(Api a) { Helper.help(); }
  protected void unbindApi(Api a) { Helper.help(); }
}
