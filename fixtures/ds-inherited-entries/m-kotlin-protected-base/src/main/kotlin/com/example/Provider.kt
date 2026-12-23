package com.example
import org.osgi.service.component.annotations.Component
import org.osgi.service.component.annotations.Reference
@Component
public class Provider : Base(), Api {
  override fun run() {}
  fun unusedPublic() {}
  private fun deadPrivate() {}
  @Reference private fun bindApi(a: Api) { Helper.help() }
}
