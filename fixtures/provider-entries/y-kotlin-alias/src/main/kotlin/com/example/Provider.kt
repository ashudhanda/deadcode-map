package com.example
import com.google.auto.service.AutoService as Register
@Register(Api::class)
public class Provider : Api {
  override fun run() { Helper.help() }
  public fun unusedPublic() {}
  private fun deadPrivate() {}
}
