package com.example;
public interface Companions {
  default void unbindApi(Api a) { Helper.help(); }
  default void updatedApi(Api a) { Helper.help(); }
}
