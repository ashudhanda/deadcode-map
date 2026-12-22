package com.example
import org.pf4j.Extension
@Extension
public class Provider : Api {
  override fun run() { Helper.help() }
  public fun unusedPublic() {}
  private fun deadPrivate() {}
}
