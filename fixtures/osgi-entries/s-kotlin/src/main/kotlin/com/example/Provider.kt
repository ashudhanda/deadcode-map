package com.example
import org.osgi.service.component.annotations.Component
@Component
public class Provider : Api {
  override fun run() { Helper.help() }
  public fun unusedPublic() {}
  private fun deadPrivate() {}
}
