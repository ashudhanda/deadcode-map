package com.example
import org.osgi.service.component.annotations.Component
import org.osgi.service.component.annotations.Reference
@Component
public class Provider : Api {
  override fun run() {}
  public fun unusedPublic() {}
  private fun deadPrivate() {}
  @Reference(unbind = "lostApi", updated = "changedApi") private fun bindApi(a: Api) { Helper.help() }
  private fun lostApi(a: Api) { Helper.help() }
  private fun changedApi(a: Api) { Helper.help() }
  private fun unbindApi(a: Api) { Helper.help() }
}
