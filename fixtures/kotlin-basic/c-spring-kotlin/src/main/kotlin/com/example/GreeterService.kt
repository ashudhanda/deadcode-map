package com.example

import org.springframework.stereotype.Service

@Service
class GreeterService {
    fun greet(): String = "hello"

    private fun deadServiceHelper(): String = "dead"
}
