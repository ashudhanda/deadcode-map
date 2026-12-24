package com.example;
import org.apache.felix.scr.annotations.Component;
import org.apache.felix.scr.annotations.Reference;
import org.apache.felix.scr.annotations.Service;
@Component(componentAbstract=true)
@Service({Other.class, Api.class})
public abstract class Base {
  @Reference protected Api api;
  protected void bindApi(Api a) { Helper.help(); }
  protected void unbindApi(Api a) { Helper.help(); }
}
