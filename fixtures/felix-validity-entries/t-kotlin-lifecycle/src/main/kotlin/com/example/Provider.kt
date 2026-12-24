package com.example
import org.apache.felix.scr.annotations.Component
@Component(activate = "startUp", ds = true)
public class Provider : Api {
  override fun run() {}
  public fun unusedPublic() {}
  private fun deadPrivate() {}
  private fun startUp(props: Map<String, Any>) { Helper.help() }
}
