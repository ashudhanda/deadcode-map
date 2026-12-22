package com.example
import com.google.auto.service.AutoService
@AutoService(Api::class)
public class Provider : Api {
  override fun run() { Helper.help() }
  public fun unusedPublic() {}
  private fun deadPrivate() {}
}
