package com.example
@AutoService(Api::class)
public class Provider : Api {
  override fun run() { Helper.help() }
  public fun unusedPublic() {}
  private fun deadPrivate() {}
}
