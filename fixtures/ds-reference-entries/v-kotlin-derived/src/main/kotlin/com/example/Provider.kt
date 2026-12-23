package com.example
import org.osgi.service.component.annotations.Component
import org.osgi.service.component.annotations.Reference
@Component
public class Provider : Api {
  override fun run() {}
  public fun unusedPublic() {}
  private fun deadPrivate() {}
  @Reference private fun bindApi(a: Api) { Helper.help() }
  private fun unbindApi(a: Api) { Helper.help() }
  private fun updatedApi(a: Api) { Helper.help() }
}
