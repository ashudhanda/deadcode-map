package com.example;
import org.apache.felix.scr.annotations.Component;
import org.apache.felix.scr.annotations.Reference;
@Component(componentAbstract=true)
@Reference(name="api", referenceInterface=Api.class, bind="gotApi", unbind="lostApi")
public abstract class Base {
  protected void gotApi(Api a) { Helper.help(); }
  protected void lostApi(Api a) { Helper.help(); }
}
